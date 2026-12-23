import {
	APIConnectionError,
	APIError,
	APITimeoutError,
	SelloSignError,
} from './errors.js'
import type { Environment, ProblemDetails } from './generated/types.js'
import { Page, PagePromise } from './pagination.js'
import { VERSION } from './version.js'

export const DEFAULT_BASE_URL = 'https://api.sign.sello.tax'

/** The workspace of the key: what `workspace` is unless it's set. */
export const SELF = 'self'

export interface ClientOptions {
	/** Sello Sign's API key (`sign_test_…` or `sign_prod_…`). Defaults to `SELLO_SIGN_API_KEY`. */
	apiKey?: string
	/**
	 * Sello Sign's URL —your own installation's, if you run one—. Defaults to
	 * `SELLO_SIGN_BASE_URL`, or `https://api.sign.sello.tax`.
	 */
	baseURL?: string
	/** The workspace whose organizations, keys and signatures the client reads: `self`, the key's, by default. */
	workspace?: string
	/** How long a request may take, in milliseconds: 60 seconds by default. */
	timeout?: number
	/** How many times a failed request is tried again: 2 by default. */
	maxRetries?: number
	/** The `fetch` to use; the global one by default. */
	fetch?: typeof fetch
	/** Headers sent with every request. */
	defaultHeaders?: Record<string, string>
}

export interface RequestOptions {
	/**
	 * This request's Sello Sign, instead of the client's: its URL, as in
	 * `ClientOptions`. A key is of the installation that made it, so another
	 * installation's URL goes with its own `apiKey`.
	 */
	baseURL?: string
	/** This request's API key, instead of the client's. */
	apiKey?: string
	/** This request's workspace, instead of the client's. */
	workspace?: string
	/** This request's timeout, in milliseconds. */
	timeout?: number
	/** This request's retries. */
	maxRetries?: number
	signal?: AbortSignal
	headers?: Record<string, string>
}

/**
 * A document to sign, as it is: a JSON value (El Salvador, Honduras), sent as
 * `JSON.stringify` writes it, with its members in their order; or its text
 * —or its bytes—, sent byte for byte: XML if it starts with `<`, JSON if not.
 */
export type DocumentBody = string | Uint8Array | object

/** A request as the generated resources describe it. */
export interface RequestSpec {
	method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
	/** Its path; `{workspace_id}` is the request's workspace. */
	path: string
	headers?: Record<string, string>
	query?: Record<string, string | number | boolean | string[] | undefined>
	/** A JSON body. */
	body?: unknown
	/** A document to sign, as it is. */
	document?: DocumentBody
	/** Sending it again can't make a second thing. */
	retrySafe: boolean
	response: 'json' | 'none'
}

const MAX_RETRY_AFTER = 60_000

/** The environment a key is of, by its prefix. */
export function environmentOf(apiKey: string): Environment | undefined {
	if (apiKey.startsWith('sign_test_')) return 'test'
	if (apiKey.startsWith('sign_prod_')) return 'prod'
	return undefined
}

const trimURL = (url: string): string => url.replace(/\/+$/, '')

const env = (name: string): string | undefined =>
	(globalThis as { process?: { env?: Record<string, string | undefined> } })
		.process?.env?.[name]

/** What every generated resource sends its requests through. */
export class Core {
	readonly apiKey: string
	readonly baseURL: string
	readonly workspace: string
	readonly environment?: Environment
	private readonly timeout: number
	private readonly maxRetries: number
	private readonly fetch: typeof fetch
	private readonly defaultHeaders: Record<string, string>

	constructor(options: ClientOptions = {}) {
		const apiKey = options.apiKey ?? env('SELLO_SIGN_API_KEY')
		if (!apiKey)
			throw new SelloSignError(
				'No API key: pass apiKey or set SELLO_SIGN_API_KEY (sign_test_… or sign_prod_…).'
			)
		this.apiKey = apiKey
		this.environment = environmentOf(apiKey)
		// An empty URL is none: `SELLO_SIGN_BASE_URL=` in a .env file.
		this.baseURL = trimURL(
			options.baseURL || env('SELLO_SIGN_BASE_URL') || DEFAULT_BASE_URL
		)
		this.workspace = options.workspace ?? SELF
		this.timeout = options.timeout ?? 60_000
		this.maxRetries = options.maxRetries ?? 2
		const f = options.fetch ?? globalThis.fetch
		if (!f) throw new SelloSignError('No fetch: pass one in options.fetch.')
		this.fetch = f.bind(globalThis)
		this.defaultHeaders = options.defaultHeaders ?? {}
	}

	async request<T>(
		spec: RequestSpec,
		options: RequestOptions = {}
	): Promise<T> {
		const apiKey = options.apiKey ?? this.apiKey
		if (!apiKey)
			throw new SelloSignError("No API key: the request's apiKey is empty.")
		const path = spec.path.replace(
			'{workspace_id}',
			encodeURIComponent(options.workspace ?? this.workspace)
		)
		const url = new URL(trimURL(options.baseURL || this.baseURL) + path)
		for (const [k, v] of Object.entries(spec.query ?? {})) {
			if (v === undefined) continue
			if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x))
			else url.searchParams.set(k, String(v))
		}

		const headers: Record<string, string> = {
			'X-API-Key': apiKey,
			Accept: 'application/json',
			'User-Agent': `sello-sign-sdk-typescript/${VERSION}`,
			...this.defaultHeaders,
			...spec.headers,
		}
		let payload: string | Uint8Array | undefined
		if (spec.document !== undefined) {
			const d = encodeDocument(spec.document)
			payload = d.payload
			headers['Content-Type'] = d.contentType
		} else if (spec.body !== undefined) {
			payload = JSON.stringify(spec.body)
			headers['Content-Type'] = 'application/json'
		}
		Object.assign(headers, options.headers)

		const retries = options.maxRetries ?? this.maxRetries
		const timeout = options.timeout ?? this.timeout
		for (let attempt = 0; ; attempt++) {
			let res: Response
			try {
				res = await this.send(
					url,
					spec.method,
					headers,
					payload,
					timeout,
					options.signal
				)
			} catch (err) {
				if (options.signal?.aborted) throw err
				if (spec.retrySafe && attempt < retries) {
					await sleep(backoff(attempt), options.signal)
					continue
				}
				throw err
			}
			if (res.ok) return (await this.parse(spec, res)) as T

			const error = await this.error(res)
			if (attempt < retries && retryable(res.status, spec.retrySafe)) {
				const wait = retryAfter(res.headers) ?? backoff(attempt)
				if (wait <= MAX_RETRY_AFTER) {
					await sleep(wait, options.signal)
					continue
				}
			}
			throw error
		}
	}

	/** A list's pages, each asked for with the previous one's `next_cursor`. */
	page<T>(spec: RequestSpec, options: RequestOptions = {}): PagePromise<T> {
		const fetchPage = async (cursor?: string): Promise<Page<T>> => {
			const query = { ...spec.query, ...(cursor ? { cursor } : {}) }
			const r = await this.request<{ items: T[]; next_cursor?: string | null }>(
				{ ...spec, query },
				options
			)
			return new Page(r.items ?? [], r.next_cursor ?? undefined, fetchPage)
		}
		return new PagePromise(() => fetchPage())
	}

	private async send(
		url: URL,
		method: string,
		headers: Record<string, string>,
		body: string | Uint8Array | undefined,
		timeout: number,
		signal?: AbortSignal
	): Promise<Response> {
		const timer = AbortSignal.timeout(timeout)
		const combined = signal ? AbortSignal.any([signal, timer]) : timer
		// Which Sello Sign didn't answer: a request may name its own.
		const target = `${method} ${url.origin}${url.pathname}`
		try {
			return await this.fetch(url, {
				method,
				headers,
				body: body as BodyInit | undefined,
				signal: combined,
			})
		} catch (err) {
			if (signal?.aborted) throw err
			if (timer.aborted)
				throw new APITimeoutError(`${target} timed out`, { cause: err })
			throw new APIConnectionError(
				`${target}: ${(err as Error)?.message ?? err}`,
				{ cause: err }
			)
		}
	}

	private async parse(spec: RequestSpec, res: Response): Promise<unknown> {
		if (spec.response === 'none' || res.status === 204) {
			await res.body?.cancel()
			return undefined
		}
		return res.json()
	}

	private async error(res: Response): Promise<APIError> {
		const text = await res.text().catch(() => '')
		let problem: ProblemDetails
		try {
			problem = JSON.parse(text) as ProblemDetails
			if (typeof problem !== 'object' || problem === null) throw new Error()
		} catch {
			problem = {
				type: 'about:blank',
				title: res.statusText || `HTTP ${res.status}`,
				status: res.status,
				...(text ? { detail: text.slice(0, 500) } : {}),
			}
		}
		problem.type ??= 'about:blank'
		problem.status ??= res.status
		problem.title ??= res.statusText
		return APIError.from(res.status, problem, res.headers)
	}
}

/**
 * A document's payload and its `Content-Type`: a JSON value encoded, or a
 * text or its bytes as they are, XML if it starts with `<`.
 */
export function encodeDocument(document: DocumentBody): {
	payload: string | Uint8Array
	contentType: string
} {
	if (typeof document === 'string')
		return {
			payload: document,
			contentType: document.trimStart().startsWith('<')
				? 'application/xml'
				: 'application/json',
		}
	if (document instanceof Uint8Array) {
		let i = 0
		// A UTF-8 byte order mark, and the blanks before the first character.
		if (document[0] === 0xef && document[1] === 0xbb && document[2] === 0xbf)
			i = 3
		while (
			i < document.length &&
			[0x20, 0x09, 0x0a, 0x0d].includes(document[i]!)
		)
			i++
		return {
			payload: document,
			contentType:
				document[i] === 0x3c ? 'application/xml' : 'application/json',
		}
	}
	return { payload: JSON.stringify(document), contentType: 'application/json' }
}

/** `429` always —nothing was done—, the rest only for what's safe to send again. */
function retryable(status: number, safe: boolean): boolean {
	if (status === 429) return true
	return safe && (status === 408 || status >= 500)
}

/** 0.5 s, 1 s, 2 s… up to 8 s, with jitter. */
function backoff(attempt: number): number {
	const base = Math.min(500 * 2 ** attempt, 8_000)
	return base * (0.75 + Math.random() * 0.25)
}

/** `Retry-After`, in milliseconds: seconds, or an HTTP date. */
export function retryAfter(headers: Headers): number | undefined {
	const v = headers.get('retry-after')
	if (!v) return undefined
	if (/^\d+$/.test(v.trim())) return Number(v) * 1000
	const date = Date.parse(v)
	return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason)
		const t = setTimeout(resolve, ms)
		signal?.addEventListener(
			'abort',
			() => {
				clearTimeout(t)
				reject(signal.reason)
			},
			{ once: true }
		)
	})
}
