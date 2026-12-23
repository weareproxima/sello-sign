import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
	APIConnectionError,
	APIError,
	AuthenticationError,
	ConflictError,
	InternalServerError,
	ProblemTypes,
	RateLimitError,
	SelloSign,
	SelloSignError,
	UnprocessableEntityError,
} from '../src/index.js'
import { SIGNED, fakeSign, org } from './server.js'

let sign: ReturnType<typeof fakeSign>
let client: SelloSign
const KEY = 'sign_test_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG'
const ORG = '0193a0b1-0000-7000-8000-00000000000a'
const fail = (status: number, type: string, extra: object = {}) => ({
	status,
	json: { type, title: 'Error', status, ...extra },
})

beforeEach(() => {
	sign = fakeSign()
	client = new SelloSign({ apiKey: KEY, baseURL: sign.url })
})
afterEach(() => sign.stop())

describe('the client', () => {
	test('needs a key, and says its environment', () => {
		const before = process.env.SELLO_SIGN_API_KEY
		delete process.env.SELLO_SIGN_API_KEY
		expect(() => new SelloSign()).toThrow(SelloSignError)
		process.env.SELLO_SIGN_API_KEY = before
		expect(client.environment).toBe('test')
		expect(new SelloSign({ apiKey: 'sign_prod_x' }).environment).toBe('prod')
		expect(new SelloSign({ apiKey: 'other' }).environment).toBeUndefined()
	})

	test('reads its key and its URL from the environment', async () => {
		const [key, url] = [
			process.env.SELLO_SIGN_API_KEY,
			process.env.SELLO_SIGN_BASE_URL,
		]
		process.env.SELLO_SIGN_API_KEY = 'sign_prod_env'
		process.env.SELLO_SIGN_BASE_URL = sign.url + '/'
		try {
			sign.on('GET', '/workspaces/self', { json: { id: 'W' } })
			await new SelloSign().workspaces.retrieve()
			expect(sign.received[0]!.headers.get('x-api-key')).toBe('sign_prod_env')
		} finally {
			process.env.SELLO_SIGN_API_KEY = key
			process.env.SELLO_SIGN_BASE_URL = url
		}
	})

	test('sends the key and its own User-Agent', async () => {
		sign.on('GET', '/workspaces/self', { json: { id: 'W' } })
		await client.workspaces.retrieve({ headers: { 'X-Trace': 't-1' } })
		const r = sign.received[0]!
		expect(r.headers.get('x-api-key')).toBe(KEY)
		expect(r.headers.get('authorization')).toBeNull()
		expect(r.headers.get('user-agent')).toMatch(/^sello-sign-sdk-typescript\//)
		expect(r.headers.get('x-trace')).toBe('t-1')
	})

	test("reads the key's workspace unless it's given another", async () => {
		sign.on('GET', `/workspaces/self/organizations/${ORG}`, {
			json: org(ORG),
		})
		sign.on('GET', `/workspaces/W2/organizations/${ORG}`, { json: org(ORG) })
		sign.on('GET', `/workspaces/W3/organizations/${ORG}`, { json: org(ORG) })
		await client.organizations.retrieve(ORG)
		await client.organizations.retrieve(ORG, { workspace: 'W2' })
		const other = new SelloSign({
			apiKey: KEY,
			baseURL: sign.url,
			workspace: 'W3',
		})
		await other.organizations.retrieve(ORG)
		expect(sign.received.map((r) => r.path)).toEqual([
			`/workspaces/self/organizations/${ORG}`,
			`/workspaces/W2/organizations/${ORG}`,
			`/workspaces/W3/organizations/${ORG}`,
		])
	})
})

describe("a request's own Sello Sign", () => {
	const OTHER = 'sign_prod_9876543210abcdefghijklmnopqrstuvwxyzABCDEFG'
	let other: ReturnType<typeof fakeSign>
	beforeEach(() => {
		other = fakeSign()
	})
	afterEach(() => other.stop())
	const keys = (s: ReturnType<typeof fakeSign>) =>
		s.received.map((r) => r.headers.get('x-api-key'))

	test('its URL and its key, only for that request', async () => {
		sign.on('POST', '/signatures', { json: SIGNED })
		other.on('POST', '/signatures', { json: SIGNED })
		await client.signatures.sign(
			ORG,
			{},
			{ baseURL: other.url + '/', apiKey: OTHER }
		)
		expect(keys(other)).toEqual([OTHER])
		expect(sign.received).toHaveLength(0)
		await client.signatures.sign(ORG, {})
		expect(keys(sign)).toEqual([KEY])
		// The same installation at another address: the client's key.
		await client.signatures.sign(ORG, {}, { baseURL: other.url })
		expect(keys(other)).toEqual([OTHER, KEY])
	})

	test('for every page of a list', async () => {
		other.on(
			'GET',
			'/workspaces/self/organizations',
			{ json: { items: [org('A')], next_cursor: 'c2' } },
			{ json: { items: [org('B')], next_cursor: null } }
		)
		const ids: string[] = []
		for await (const o of client.organizations.list(
			{},
			{ baseURL: other.url, apiKey: OTHER }
		))
			ids.push(o.id)
		expect(ids).toEqual(['A', 'B'])
		expect(keys(other)).toEqual([OTHER, OTHER])
		expect(sign.received).toHaveLength(0)
	})

	test('an empty URL is none; an empty key, an error', async () => {
		sign.on('GET', '/workspaces/self', { json: { id: 'W' } })
		await client.workspaces.retrieve({ baseURL: '' })
		expect(sign.received).toHaveLength(1)
		await expect(
			client.workspaces.retrieve({ baseURL: other.url, apiKey: '' })
		).rejects.toBeInstanceOf(SelloSignError)
		expect(other.received).toHaveLength(0)

		const before = process.env.SELLO_SIGN_BASE_URL
		const sent: string[] = []
		const stub = (async (url: URL) => {
			sent.push(url.origin)
			return Response.json({ id: 'W' })
		}) as unknown as typeof fetch
		try {
			process.env.SELLO_SIGN_BASE_URL = ''
			const cloud = new SelloSign({ apiKey: KEY, fetch: stub })
			await cloud.workspaces.retrieve()
			process.env.SELLO_SIGN_BASE_URL = 'http://sign.test:4441'
			const mine = new SelloSign({ apiKey: KEY, baseURL: '', fetch: stub })
			await mine.workspaces.retrieve()
		} finally {
			if (before === undefined) delete process.env.SELLO_SIGN_BASE_URL
			else process.env.SELLO_SIGN_BASE_URL = before
		}
		expect(sent).toEqual([
			'https://api.sign.sello.tax',
			'http://sign.test:4441',
		])
	})

	test("an error says which one didn't answer", async () => {
		const { url } = other
		await other.stop()
		const err = await client.signatures
			.sign(ORG, {}, { baseURL: url, apiKey: OTHER })
			.catch((e: unknown) => e)
		expect(err).toBeInstanceOf(APIConnectionError)
		expect((err as Error).message).toStartWith(`POST ${url}/signatures: `)
	})
})

describe('signing', () => {
	test('a JSON document, with its organization', async () => {
		sign.on('POST', '/signatures', { json: SIGNED })
		interface Dte {
			identificacion: { version: number }
			emisor: { nit: string; nombre: string }
		}
		const dte: Dte = {
			identificacion: { version: 1 },
			emisor: { nit: 'x', nombre: 'Pérez & Cía' },
		}
		const signed = await client.signatures.sign('0614-010101-101-1', dte)
		expect(signed.signature).toBe(SIGNED.signature)
		const r = sign.received[0]!
		expect(r.headers.get('x-organization-id')).toBe('0614-010101-101-1')
		expect(r.headers.get('content-type')).toBe('application/json')
		expect(r.body).toBe(JSON.stringify(dte))
	})

	test('a text as it is: XML, or JSON whose members keep their order', async () => {
		sign.on('POST', '/signatures', { json: SIGNED })
		const xml = '\n<?xml version="1.0"?><FacturaElectronica/>'
		await client.signatures.sign(ORG, xml)
		const json = '{"b":1,  "a":2}'
		await client.signatures.sign(ORG, json)
		await client.signatures.sign(ORG, new TextEncoder().encode(' <x/>'))
		const [a, b, c] = sign.received
		expect(a!.headers.get('content-type')).toBe('application/xml')
		expect(a!.body).toBe(xml)
		expect(b!.headers.get('content-type')).toBe('application/json')
		expect(b!.body).toBe(json)
		expect(c!.headers.get('content-type')).toBe('application/xml')
		expect(c!.body).toBe(' <x/>')
	})

	test("isn't sent again after a 500, but is after a 429", async () => {
		sign.on('POST', '/signatures', fail(500, ProblemTypes.Internal))
		await expect(client.signatures.sign(ORG, {})).rejects.toBeInstanceOf(
			InternalServerError
		)
		expect(sign.received).toHaveLength(1)
		const limited = fail(429, ProblemTypes.RateLimited, {
			applies_to: 'api_key',
			limit: 60,
		})
		sign.on(
			'POST',
			'/signatures',
			{ ...limited, headers: { 'Retry-After': '0' } },
			{ json: SIGNED }
		)
		expect((await client.signatures.sign(ORG, {})).document_type).toBe('01')
		expect(sign.received).toHaveLength(3)
	})

	test('verifies a signature', async () => {
		sign.on('POST', '/verifications', {
			json: {
				valid: true,
				document: '{}',
				document_id: 'D',
				document_type: '01',
			},
		})
		const v = await client.verifications.verify(ORG, {
			signature: SIGNED.signature,
		})
		expect(v.valid).toBe(true)
		const r = sign.received[0]!
		expect(r.headers.get('x-organization-id')).toBe(ORG)
		expect(JSON.parse(r.body)).toEqual({ signature: SIGNED.signature })
	})
})

describe('errors', () => {
	test('a problem, with its type and members', async () => {
		sign.on(
			'POST',
			'/signatures',
			fail(422, ProblemTypes.InvalidDocument, {
				detail: 'El documento no es un DTE.',
			})
		)
		const err = await client.signatures.sign(ORG, {}).catch((e: unknown) => e)
		expect(err).toBeInstanceOf(UnprocessableEntityError)
		const e = err as APIError
		expect(e.is(ProblemTypes.InvalidDocument)).toBe(true)
		expect(e.type).toBe('invalid-document')
		expect(e.detail).toBe('El documento no es un DTE.')
		expect(e.status).toBe(422)
	})

	test("the month's limit isn't waited for", async () => {
		sign.on('POST', '/signatures', {
			...fail(429, ProblemTypes.MonthlyLimitReached, {
				environment: 'test',
				limit: 1000,
				resets_at: '2027-01-01T00:00:00Z',
			}),
			headers: { 'Retry-After': '1209600' },
		})
		const err = await client.signatures.sign(ORG, {}).catch((e: unknown) => e)
		expect(err).toBeInstanceOf(RateLimitError)
		expect((err as RateLimitError).problem.resets_at).toBe(
			'2027-01-01T00:00:00Z'
		)
		expect(sign.received).toHaveLength(1)
	})

	test('a 409 is never retried; a 401 neither', async () => {
		sign.on(
			'DELETE',
			`/workspaces/self/organizations/${ORG}`,
			fail(409, ProblemTypes.OrganizationHasDelegations)
		)
		await expect(client.organizations.delete(ORG)).rejects.toBeInstanceOf(
			ConflictError
		)
		sign.on(
			'GET',
			'/workspaces/self/api-keys',
			fail(401, ProblemTypes.Unauthorized)
		)
		await expect(Promise.resolve(client.apiKeys.list())).rejects.toBeInstanceOf(
			AuthenticationError
		)
		expect(sign.received).toHaveLength(2)
	})

	test("a 503 is retried where it's safe; not where it could make a second thing", async () => {
		const down = fail(503, ProblemTypes.Unavailable)
		sign.on('POST', '/workspaces/self/api-keys', down)
		await expect(
			client.apiKeys.create({
				name: 'ci',
				environment: 'test',
				scopes: ['sign'],
			})
		).rejects.toBeInstanceOf(InternalServerError)
		expect(sign.received).toHaveLength(1)
		sign.on('GET', '/workspaces/self', down)
		await expect(
			client.workspaces.retrieve({ maxRetries: 1 })
		).rejects.toBeInstanceOf(InternalServerError)
		expect(sign.received).toHaveLength(3)
		// Creating an organization answers the one there is: it's retried.
		sign.on('POST', '/workspaces/self/organizations', down, {
			status: 201,
			json: org(ORG),
		})
		const created = await client.organizations.create({
			name: 'Ejemplo',
			tax_id: '06140101011011',
			country: 'SV',
		})
		expect(created.id).toBe(ORG)
	})

	test("an answer that isn't a problem", async () => {
		sign.on('GET', '/workspaces/self', {
			status: 502,
			body: '<html>bad gateway</html>',
		})
		const err = await client.workspaces
			.retrieve({ maxRetries: 0 })
			.catch((e: unknown) => e)
		expect(err).toBeInstanceOf(InternalServerError)
		expect((err as APIError).status).toBe(502)
		expect((err as APIError).type).toBe('about:blank')
	})
})

describe('lists and members', () => {
	test('goes through every page', async () => {
		sign.on(
			'GET',
			'/workspaces/self/organizations',
			{ json: { items: [org('A'), org('B')], next_cursor: 'c2' } },
			{ json: { items: [org('C')], next_cursor: null } }
		)
		const ids: string[] = []
		for await (const o of client.organizations.list({
			relation: 'owned',
			limit: 2,
		}))
			ids.push(o.id)
		expect(ids).toEqual(['A', 'B', 'C'])
		const [first, second] = sign.received
		expect(first!.query.get('relation')).toBe('owned')
		expect(first!.query.get('cursor')).toBeNull()
		expect(second!.query.get('cursor')).toBe('c2')
		expect(second!.query.get('limit')).toBe('2')
	})

	test('a page, awaited', async () => {
		sign.on('GET', '/workspaces/self/signatures', {
			json: { items: [{ id: 'S' }], next_cursor: 'n' },
		})
		const page = await client.signatures.list({ environment: 'prod' })
		expect(page.items).toHaveLength(1)
		expect(page.hasNextPage()).toBe(true)
		expect(page.nextCursor).toBe('n')
		expect(sign.received[0]!.query.get('environment')).toBe('prod')
	})

	test("a list that isn't paged, and a path that needs escaping", async () => {
		sign.on('GET', '/workspaces/self/organizations/a%2Fb/certificates', {
			json: { items: [], next_cursor: null },
		})
		const list = await client.certificates.list('a/b')
		expect(list.items).toEqual([])
	})

	test('a member set to null is sent, one left out is not', async () => {
		sign.on('PATCH', `/workspaces/self/organizations/${ORG}`, {
			json: org(ORG),
		})
		await client.organizations.update(ORG, { contact_email: null })
		expect(JSON.parse(sign.received[0]!.body)).toEqual({ contact_email: null })
	})

	test('a delete answers nothing', async () => {
		sign.on('DELETE', '/workspaces/self/api-keys/K', { status: 204 })
		expect(await client.apiKeys.revoke('K')).toBeUndefined()
	})
})
