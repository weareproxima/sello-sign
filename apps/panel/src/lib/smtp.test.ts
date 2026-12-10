import { createServer, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { deliverEmail } from './email'
import {
	buildMessage,
	parseAddress,
	parseSmtpUrl,
	sendSmtp,
	SmtpError,
} from './smtp'

/** An SMTP server on 127.0.0.1 that answers each command (RCPT and the end
 * of DATA as set) and keeps what it was told. */
type Fake = {
	url: (user?: string) => string
	commands: string[]
	auth: string | null
	data: string | null
	rcpt: string
	end: string
}

const servers: Server[] = []
afterEach(() => {
	for (const s of servers.splice(0)) s.close()
})

async function fakeSmtp(): Promise<Fake> {
	const fake: Fake = {
		url: () => '',
		commands: [],
		auth: null,
		data: null,
		rcpt: '250 2.1.5 ok',
		end: '250 2.0.0 queued',
	}
	const server = createServer((socket: Socket) => {
		const say = (line: string) => socket.write(`${line}\r\n`)
		let buffer = ''
		let inData = false
		let body: string[] = []
		say('220 fake ESMTP')
		socket.on('data', (chunk) => {
			buffer += chunk.toString('utf8')
			let end: number
			while ((end = buffer.indexOf('\r\n')) >= 0) {
				const line = buffer.slice(0, end)
				buffer = buffer.slice(end + 2)
				if (inData) {
					if (line === '.') {
						inData = false
						fake.data = body.join('\r\n')
						say(fake.end)
					} else {
						// RFC 5321 §4.5.2: the client doubled a leading dot.
						body.push(line.startsWith('.') ? line.slice(1) : line)
					}
					continue
				}
				const upper = line.toUpperCase()
				fake.commands.push(
					upper.startsWith('AUTH')
						? 'AUTH'
						: line.split(' ')[0] === 'EHLO'
							? 'EHLO'
							: line
				)
				if (upper.startsWith('EHLO')) {
					say('250-fake')
					say('250-AUTH PLAIN')
					say('250 SIZE 1000000')
				} else if (upper.startsWith('AUTH PLAIN ')) {
					fake.auth = line.slice('AUTH PLAIN '.length)
					say('235 2.7.0 ok')
				} else if (upper.startsWith('MAIL FROM:')) say('250 2.1.0 ok')
				else if (upper.startsWith('RCPT TO:')) say(fake.rcpt)
				else if (upper === 'DATA') {
					inData = true
					body = []
					say('354 go ahead')
				} else if (upper === 'QUIT') {
					say('221 bye')
					socket.end()
				} else say('502 5.5.1 unknown')
			}
		})
	})
	servers.push(server)
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as { port: number }
	fake.url = (user) => `smtp://${user ? `${user}@` : ''}127.0.0.1:${port}`
	return fake
}

/** The message as the server got it: its headers and the decoded parts. */
function read(data: string) {
	const [head, ...rest] = data.split('\r\n\r\n')
	const headers = Object.fromEntries(
		head!.split('\r\n').map((l) => {
			const i = l.indexOf(':')
			return [l.slice(0, i), l.slice(i + 2)]
		})
	)
	return { headers, rest: rest.join('\r\n\r\n') }
}

const decode = (b64: string) =>
	new TextDecoder().decode(
		Uint8Array.from(atob(b64.replace(/\s+/g, '')), (c) => c.charCodeAt(0))
	)

describe('parseSmtpUrl', () => {
	it('reads smtps:// and a local smtp://', () => {
		expect(
			parseSmtpUrl('smtps://no%40sign.sello.tax:p%40ss@mx.recado.email')
		).toEqual({
			host: 'mx.recado.email',
			port: 465,
			secure: true,
			username: 'no@sign.sello.tax',
			password: 'p@ss',
		})
		expect(parseSmtpUrl('smtp://127.0.0.1:1025')).toMatchObject({
			host: '127.0.0.1',
			port: 1025,
			secure: false,
			username: null,
		})
	})

	it('refuses the rest without repeating the URL', () => {
		for (const raw of [
			'',
			'https://u:secret@x',
			'smtp://u:secret@mail.example.com',
			'smtps://u:secret@host:70000',
		]) {
			expect(() => parseSmtpUrl(raw)).toThrow(/^SMTP_URL/)
			try {
				parseSmtpUrl(raw)
			} catch (e) {
				expect(String(e)).not.toContain('secret')
			}
		}
	})
})

describe('buildMessage', () => {
	it('writes the headers and both parts, in UTF-8', () => {
		const text = buildMessage({
			from: 'Sello Sign <no-reply@sign.sello.tax>',
			to: 'ana@example.com',
			replyTo: 'José <jose@example.com>',
			subject: 'Solicitud de ventas: Año fiscal',
			text: 'Hola.\n.Con punto',
			html: '<p>Hola</p>',
			date: new Date('2026-12-10T02:30:00Z'),
		})
		const { headers, rest } = read(text)
		expect(headers.From).toBe('Sello Sign <no-reply@sign.sello.tax>')
		expect(headers.To).toBe('<ana@example.com>')
		expect(headers['Reply-To']).toMatch(
			/^=\?UTF-8\?B\?.+\?= <jose@example\.com>$/
		)
		expect(headers.Subject).toMatch(/^=\?UTF-8\?B\?/)
		expect(headers.Date).toBe('Thu, 10 Dec 2026 02:30:00 +0000')
		expect(headers['Message-ID']).toMatch(/^<[0-9a-f]{32}@sign\.sello\.tax>$/)
		expect(headers['Content-Type']).toMatch(
			/^multipart\/alternative; boundary="/
		)
		expect(rest).toContain('Content-Type: text/plain; charset=utf-8')
		expect(rest).toContain('Content-Type: text/html; charset=utf-8')
	})

	it('refuses a header with a line break', () => {
		expect(() =>
			buildMessage({
				from: 'a@b.c',
				to: 'x@y.z',
				subject: 'a\r\nBcc: z@z.z',
				text: '',
			})
		).toThrow()
	})

	it('reads an address with or without a name', () => {
		expect(parseAddress('Sello Sign <no-reply@sign.sello.tax>')).toEqual({
			name: 'Sello Sign',
			address: 'no-reply@sign.sello.tax',
		})
		expect(parseAddress('a@b.c')).toEqual({ name: '', address: 'a@b.c' })
		expect(() => parseAddress('not an address')).toThrow()
	})
})

describe('sendSmtp', () => {
	it('logs in, sends the envelope and the message, and quits', async () => {
		const fake = await fakeSmtp()
		await deliverEmail(
			{
				to: 'ana@example.com',
				replyTo: 'jose@example.com',
				subject: 'Hola',
				text: 'Línea uno.\n.línea con punto',
				html: '<p>Hola</p>',
			},
			{
				smtpUrl: fake.url('noreply%40sign.example:clave'),
				resendKey: 're_never',
				from: 'Sello Sign <noreply@sign.example>',
			},
			() => {
				throw new Error('SMTP_URL goes before Resend')
			}
		)
		expect(fake.commands).toEqual([
			'EHLO',
			'AUTH',
			'MAIL FROM:<noreply@sign.example>',
			'RCPT TO:<ana@example.com>',
			'DATA',
			'QUIT',
		])
		expect(decode(fake.auth!)).toBe('\0noreply@sign.example\0clave')
		const { headers, rest } = read(fake.data!)
		expect(headers['Reply-To']).toBe('<jose@example.com>')
		const plain = rest.split('\r\n\r\n')[1]!.split('\r\n--')[0]!
		expect(decode(plain)).toBe('Línea uno.\n.línea con punto')
	})

	it('sends no login without a user', async () => {
		const fake = await fakeSmtp()
		const server = parseSmtpUrl(fake.url())
		await sendSmtp(
			server,
			{ from: 'a@b.c', to: 'x@y.z' },
			buildMessage({ from: 'a@b.c', to: 'x@y.z', subject: 's', text: 't' })
		)
		expect(fake.commands).not.toContain('AUTH')
	})

	it('throws the code, permanent for a 5xx, never the address or password', async () => {
		for (const [rcpt, end, permanent] of [
			['550 5.1.1 <x@y.z> unknown', '250 ok', true],
			['250 ok', '554 5.7.1 <x@y.z> refused', true],
			['451 4.3.0 later', '250 ok', false],
		] as const) {
			const fake = await fakeSmtp()
			fake.rcpt = rcpt
			fake.end = end
			const error = await sendSmtp(
				parseSmtpUrl(fake.url('u:secret')),
				{ from: 'a@b.c', to: 'x@y.z' },
				buildMessage({ from: 'a@b.c', to: 'x@y.z', subject: 's', text: 't' })
			).catch((e: unknown) => e)
			expect(error).toBeInstanceOf(SmtpError)
			expect((error as SmtpError).permanent).toBe(permanent)
			expect(String(error)).not.toMatch(/x@y|secret/)
		}
	})

	it('fails when the server is not there', async () => {
		const fake = await fakeSmtp()
		const url = fake.url()
		for (const s of servers.splice(0)) s.close()
		await expect(
			sendSmtp(parseSmtpUrl(url), { from: 'a@b.c', to: 'x@y.z' }, 'x', {
				timeoutMs: 2000,
			})
		).rejects.toThrow(/SMTP/)
	})
})
