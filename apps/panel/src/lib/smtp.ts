/**
 * A small SMTP client for the panel's e-mail (`lib/email.ts`), over
 * `node:tls` and `node:net`: Workers has both with `nodejs_compat`, and
 * Node runs it as is (the tests, a self-hosted panel). `SMTP_URL` says where:
 * `smtps://user:pass@host:port`, TLS from the start (465 by default: what a
 * deployment uses; in the cloud, Recado's `mx.recado.email`), or
 * `smtp://host:port`, plain (587 by default), only for a server on this
 * machine like a local Mailpit: never a password in the clear.
 *
 * Server only: the URL carries a password, and no error repeats it.
 */

import { connect as connectNet } from 'node:net'
import { connect as connectTls } from 'node:tls'

export type SmtpServer = {
	host: string
	port: number
	/** `smtps://`: TLS from the start. */
	secure: boolean
	username: string | null
	password: string | null
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/** Reads `SMTP_URL`. Throws without repeating it: it carries a password. */
export function parseSmtpUrl(raw: string): SmtpServer {
	let url: URL
	try {
		url = new URL(raw.trim())
	} catch {
		throw new Error('SMTP_URL must be smtps://user:pass@host:port')
	}
	const secure = url.protocol === 'smtps:'
	if ((!secure && url.protocol !== 'smtp:') || !url.hostname) {
		throw new Error('SMTP_URL must be smtps://user:pass@host:port')
	}
	const port = url.port ? Number(url.port) : secure ? 465 : 587
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error('SMTP_URL: the port is not a number from 1 to 65535')
	}
	const username = url.username ? decodeURIComponent(url.username) : null
	if (!secure && username && !LOOPBACK.has(url.hostname)) {
		throw new Error(
			'SMTP_URL: smtp:// would send the password in the clear: use smtps://'
		)
	}
	return {
		host: url.hostname.replace(/^\[|\]$/g, ''),
		port,
		secure,
		username,
		password: url.password ? decodeURIComponent(url.password) : null,
	}
}

/** The server refused a step: its code, never its text (which may repeat
 * an address). `permanent` for a 5xx. */
export class SmtpError extends Error {
	constructor(
		readonly code: number,
		readonly step: string
	) {
		super(`SMTP answered ${code} to ${step}`)
		this.name = 'SmtpError'
	}

	get permanent(): boolean {
		return this.code >= 500
	}
}

type Reply = { code: number; lines: string[] }

/** The server's replies, as they come: a reply ends at its line `NNN text`
 * (a space, or nothing, after the code; `NNN-` goes on). */
class Replies {
	private buffer = ''
	private lines: string[] = []
	private ready: Reply[] = []
	private waiting: {
		resolve: (r: Reply) => void
		reject: (e: Error) => void
	} | null = null
	private failure: Error | null = null
	private decoder = new TextDecoder()

	push(chunk: Uint8Array | string) {
		this.buffer +=
			typeof chunk === 'string'
				? chunk
				: this.decoder.decode(chunk, { stream: true })
		let end: number
		while ((end = this.buffer.indexOf('\n')) >= 0) {
			const line = this.buffer.slice(0, end).replace(/\r$/, '')
			this.buffer = this.buffer.slice(end + 1)
			this.lines.push(line)
			if (/^\d{3}(?: |$)/.test(line)) {
				this.deliver({ code: Number(line.slice(0, 3)), lines: this.lines })
				this.lines = []
			}
		}
	}

	fail(error: Error) {
		this.failure ??= error
		if (this.waiting) {
			this.waiting.reject(this.failure)
			this.waiting = null
		}
	}

	next(): Promise<Reply> {
		const reply = this.ready.shift()
		if (reply) return Promise.resolve(reply)
		if (this.failure) return Promise.reject(this.failure)
		return new Promise((resolve, reject) => {
			this.waiting = { resolve, reject }
		})
	}

	private deliver(reply: Reply) {
		if (this.waiting) {
			this.waiting.resolve(reply)
			this.waiting = null
		} else {
			this.ready.push(reply)
		}
	}
}

/** UTF-8 in base64, on Workers and in Node alike. */
function base64(text: string): string {
	let binary = ''
	for (const byte of new TextEncoder().encode(text)) {
		binary += String.fromCharCode(byte)
	}
	return btoa(binary)
}

/**
 * Sends `message` (RFC 5322 text, lines ending in CRLF: `buildMessage`) from
 * `from` to `to` through `server`, then closes. Throws `SmtpError` when the
 * server refuses a step, and a plain `Error` when it can't be reached or
 * doesn't answer within `timeoutMs`.
 */
export async function sendSmtp(
	server: SmtpServer,
	envelope: { from: string; to: string },
	message: string,
	{ timeoutMs = 30_000 }: { timeoutMs?: number } = {}
): Promise<void> {
	for (const address of [envelope.from, envelope.to]) {
		if (/[\r\n<>\s]/.test(address) || !address.includes('@')) {
			throw new Error('SMTP: an envelope address is not an address')
		}
	}
	const replies = new Replies()
	const socket = await new Promise<ReturnType<typeof connectNet>>(
		(resolve, reject) => {
			const onError = (e: Error) =>
				reject(new Error(`SMTP: can't reach the server: ${e.message}`))
			const s = server.secure
				? connectTls(
						{ host: server.host, port: server.port, servername: server.host },
						() => resolve(s)
					)
				: connectNet({ host: server.host, port: server.port }, () => resolve(s))
			s.once('error', onError)
			s.on('data', (chunk: Uint8Array | string) => replies.push(chunk))
			s.on('error', (e: Error) =>
				replies.fail(new Error(`SMTP: the connection failed: ${e.message}`))
			)
			s.on('close', () =>
				replies.fail(new Error('SMTP: the server closed the connection'))
			)
		}
	)
	const timer = setTimeout(() => {
		replies.fail(new Error(`SMTP: no answer within ${timeoutMs} ms`))
		socket.destroy()
	}, timeoutMs)
	const expect = async (step: string, ...codes: number[]) => {
		const reply = await replies.next()
		if (!codes.includes(reply.code)) throw new SmtpError(reply.code, step)
		return reply
	}
	const command = (line: string) => socket.write(`${line}\r\n`)
	try {
		await expect('the greeting', 220)
		const hello = envelope.from.split('@').pop() || 'localhost'
		command(`EHLO ${hello}`)
		await expect('EHLO', 250)
		if (server.username) {
			command(
				`AUTH PLAIN ${base64(`\0${server.username}\0${server.password ?? ''}`)}`
			)
			await expect('AUTH', 235)
		}
		command(`MAIL FROM:<${envelope.from}>`)
		await expect('MAIL FROM', 250)
		command(`RCPT TO:<${envelope.to}>`)
		await expect('RCPT TO', 250, 251)
		command('DATA')
		await expect('DATA', 354)
		// The transparency of RFC 5321 §4.5.2: a line that starts with a dot
		// gets another; then the end, a line with only a dot.
		const body = message
			.replace(/\r?\n/g, '\r\n')
			.replace(/^\./gm, '..')
			.replace(/(\r\n)?$/, '\r\n')
		socket.write(`${body}.\r\n`)
		await expect('the message', 250)
		command('QUIT')
		// Taken: whatever QUIT answers doesn't change it.
		await replies.next().catch(() => undefined)
	} finally {
		clearTimeout(timer)
		socket.end()
	}
}

export type MimeMessage = {
	/** `Name <address>` or a bare address: `EMAIL_FROM`. */
	from: string
	to: string
	replyTo?: string
	subject: string
	text: string
	html?: string
	date?: Date
}

/** Splits `Name <address>` (or a bare address) into its parts. */
export function parseAddress(value: string): { name: string; address: string } {
	const match = /^\s*(?:"?([^"<]*?)"?\s*)?<([^<>\s]+@[^<>\s]+)>\s*$/.exec(value)
	if (match) return { name: (match[1] ?? '').trim(), address: match[2]! }
	const bare = value.trim()
	if (/^[^<>\s"]+@[^<>\s"]+$/.test(bare)) return { name: '', address: bare }
	throw new Error('not an address')
}

const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s)

/** A header's text: as is when it's plain ASCII, an RFC 2047 word if not. */
function encodeWord(text: string): string {
	return isAscii(text) ? text : `=?UTF-8?B?${base64(text)}?=`
}

function formatAddress({ name, address }: { name: string; address: string }) {
	if (!name) return `<${address}>`
	const display = !isAscii(name)
		? encodeWord(name)
		: /^[\w !#$%&'*+\-/=?^`{|}~]*$/.test(name)
			? name
			: `"${name.replace(/["\\]/g, '\\$&')}"`
	return `${display} <${address}>`
}

/** Base64, in lines of 76. */
function base64Lines(text: string): string {
	return (base64(text).match(/.{1,76}/g) ?? ['']).join('\r\n')
}

function randomHex(bytes: number): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
		b.toString(16).padStart(2, '0')
	).join('')
}

/** RFC 5322's date: `Wed, 10 Dec 2026 02:30:00 +0000`. */
const rfc5322Date = (date: Date) => date.toUTCString().replace(/GMT$/, '+0000')

/**
 * `message` as RFC 5322 text with CRLF line breaks: its text, and its HTML as
 * the alternative when it has one, both UTF-8 in base64. Throws on a header
 * with a line break.
 */
export function buildMessage(message: MimeMessage): string {
	for (const value of [message.to, message.replyTo ?? '', message.subject]) {
		if (/[\r\n]/.test(value)) throw new Error('a header has a line break')
	}
	const from = parseAddress(message.from)
	const domain = from.address.split('@').pop()!
	const headers = [
		`From: ${formatAddress(from)}`,
		`To: ${formatAddress(parseAddress(message.to))}`,
		...(message.replyTo
			? [`Reply-To: ${formatAddress(parseAddress(message.replyTo))}`]
			: []),
		`Subject: ${encodeWord(message.subject)}`,
		`Date: ${rfc5322Date(message.date ?? new Date())}`,
		`Message-ID: <${randomHex(16)}@${domain}>`,
		'MIME-Version: 1.0',
	]
	const part = (type: string, content: string) => [
		`Content-Type: ${type}; charset=utf-8`,
		'Content-Transfer-Encoding: base64',
		'',
		base64Lines(content),
	]
	if (!message.html) {
		return [...headers, ...part('text/plain', message.text)].join('\r\n')
	}
	const boundary = `=_${randomHex(12)}`
	return [
		...headers,
		`Content-Type: multipart/alternative; boundary="${boundary}"`,
		'',
		`--${boundary}`,
		...part('text/plain', message.text),
		`--${boundary}`,
		...part('text/html', message.html),
		`--${boundary}--`,
	].join('\r\n')
}
