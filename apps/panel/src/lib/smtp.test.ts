import { afterEach, describe, expect, it } from 'vitest'

import { deliverEmail } from './email'
import { closeSmtp, decodeBase64, fakeSmtp, readMessage } from './fake-smtp'
import {
	buildMessage,
	parseAddress,
	parseSmtpUrl,
	sendSmtp,
	SmtpError,
} from './smtp'

afterEach(closeSmtp)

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
		const { headers, rest } = readMessage(text)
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
				from: 'Sello Sign <noreply@sign.example>',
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
		expect(decodeBase64(fake.auth!)).toBe('\0noreply@sign.example\0clave')
		const { headers, rest } = readMessage(fake.data!)
		expect(headers['Reply-To']).toBe('<jose@example.com>')
		const plain = rest.split('\r\n\r\n')[1]!.split('\r\n--')[0]!
		expect(decodeBase64(plain)).toBe('Línea uno.\n.línea con punto')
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
		closeSmtp()
		await expect(
			sendSmtp(parseSmtpUrl(url), { from: 'a@b.c', to: 'x@y.z' }, 'x', {
				timeoutMs: 2000,
			})
		).rejects.toThrow(/SMTP/)
	})
})
