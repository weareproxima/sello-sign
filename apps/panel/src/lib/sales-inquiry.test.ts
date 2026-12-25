import { afterEach, describe, expect, it, vi } from 'vitest'

import { closeSmtp, decodeBase64, fakeSmtp, readMessage } from './fake-smtp'
import {
	InquiryLimiter,
	handleInquiry,
	inquiryEmail,
	parseInquiry,
	preflight,
} from './sales-inquiry'

const SITE = 'https://sello.tax'
const valid = {
	company: '  Acme, S.A. ',
	contactName: 'Ana',
	email: 'ana@acme.example',
	country: 'SV',
	expectedIssuers: '10-50',
	expectedDocuments: '10k',
	timeline: 'asap',
	message: null,
}

function post(body: unknown, origin = SITE, ip = '203.0.113.1') {
	return new Request('https://sign.sello.tax/sales-inquiry', {
		method: 'POST',
		headers: {
			origin,
			'content-type': 'application/json',
			'cf-connecting-ip': ip,
		},
		body: typeof body === 'string' ? body : JSON.stringify(body),
	})
}

const deps = (over: Partial<Parameters<typeof handleInquiry>[1]> = {}) => ({
	siteOrigin: SITE,
	email: {
		smtpUrl: null,
		sales: 'sales@x',
		from: 'Sign <no@x>',
	},
	sender: async () => null,
	newId: () => 'id-1',
	limiter: new InquiryLimiter(),
	...over,
})

afterEach(() => {
	vi.restoreAllMocks()
	closeSmtp()
})

describe('parseInquiry', () => {
	it('takes what the dialog sends, trimmed', () => {
		expect(parseInquiry(valid)).toEqual({
			...valid,
			company: 'Acme, S.A.',
			message: null,
		})
	})

	it('needs a company, a name and an e-mail with @', () => {
		expect(parseInquiry({ ...valid, company: ' ' })).toBeNull()
		expect(parseInquiry({ ...valid, contactName: undefined })).toBeNull()
		expect(parseInquiry({ ...valid, email: 'ana' })).toBeNull()
		expect(parseInquiry(null)).toBeNull()
		expect(parseInquiry([valid])).toBeNull()
	})

	it('falls back to «exploring» and cuts what is too long', () => {
		const parsed = parseInquiry({
			...valid,
			timeline: 'tomorrow',
			country: 'El Salvador y más',
			message: 'x'.repeat(5000),
		})
		expect(parsed?.timeline).toBe('exploring')
		expect(parsed?.country).toHaveLength(10)
		expect(parsed?.message).toHaveLength(4000)
	})
})

describe('CORS', () => {
	it('answers the preflight of Sello’s site, with credentials', () => {
		const res = preflight(
			new Request('https://sign.sello.tax/sales-inquiry', {
				method: 'OPTIONS',
				headers: { origin: SITE },
			}),
			SITE
		)
		expect(res.status).toBe(204)
		expect(res.headers.get('access-control-allow-origin')).toBe(SITE)
		expect(res.headers.get('access-control-allow-credentials')).toBe('true')
		expect(res.headers.get('access-control-allow-methods')).toBe(
			'POST, OPTIONS'
		)
		expect(res.headers.get('access-control-allow-headers')).toBe('Content-Type')
	})

	it('gives nothing to another origin', async () => {
		const res = preflight(
			new Request('https://sign.sello.tax/sales-inquiry', {
				method: 'OPTIONS',
				headers: { origin: 'https://evil.example' },
			}),
			SITE
		)
		expect(res.headers.get('access-control-allow-origin')).toBeNull()
		expect(res.headers.get('vary')).toBe('Origin')
		vi.spyOn(console, 'info').mockImplementation(() => {})
		const posted = await handleInquiry(
			post(valid, 'https://evil.example'),
			deps()
		)
		expect(posted.headers.get('access-control-allow-origin')).toBeNull()
	})
})

describe('handleInquiry', () => {
	it('answers { ok, id } and sends to the console without a mail server', async () => {
		const info = vi.spyOn(console, 'info').mockImplementation(() => {})
		const res = await handleInquiry(post(valid), deps())
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ ok: true, id: 'id-1' })
		expect(res.headers.get('access-control-allow-origin')).toBe(SITE)
		expect(info.mock.calls[0]?.[0]).toContain('[email] to=sales@x')
	})

	it('answers 400 with a message for a bad body', async () => {
		let res = await handleInquiry(post('{nope'), deps())
		expect(res.status).toBe(400)
		expect(await res.json()).toEqual({ message: 'Invalid JSON body' })
		expect(res.headers.get('access-control-allow-origin')).toBe(SITE)
		res = await handleInquiry(post({ ...valid, email: 'x' }), deps())
		expect(res.status).toBe(400)
		expect(await res.json()).toEqual({ message: 'Missing required fields' })
	})

	it('sends by SMTP, with reply-to the visitor and who is signed in', async () => {
		const smtp = await fakeSmtp()
		const res = await handleInquiry(
			post(valid),
			deps({
				email: {
					smtpUrl: smtp.url(),
					sales: 'sales@sign.example',
					from: 'Sign <no@sign.example>',
				},
				sender: async () => ({ id: 'u1', name: 'Ana', email: 'ana@x' }),
			})
		)
		expect(res.status).toBe(200)
		expect(smtp.commands).toContain('MAIL FROM:<no@sign.example>')
		expect(smtp.commands).toContain('RCPT TO:<sales@sign.example>')
		const { headers, rest } = readMessage(smtp.data!)
		expect(headers['Reply-To']).toBe('<ana@acme.example>')
		const plain = rest.split('\r\n\r\n')[1]!.split('\r\n--')[0]!
		expect(decodeBase64(plain)).toContain('ana@x')
	})

	it('still answers ok when the mail server refuses it, and logs the inquiry', async () => {
		const smtp = await fakeSmtp()
		smtp.rcpt = '550 5.1.1 unknown'
		const error = vi.spyOn(console, 'error').mockImplementation(() => {})
		const res = await handleInquiry(
			post(valid),
			deps({
				email: {
					smtpUrl: smtp.url(),
					sales: 's@x.example',
					from: 'f@x.example',
				},
			})
		)
		expect(res.status).toBe(200)
		expect(error.mock.calls[0]?.[0]).toContain('ana@acme.example')
	})

	it('limits each address', async () => {
		vi.spyOn(console, 'info').mockImplementation(() => {})
		const limiter = new InquiryLimiter(2, 60_000)
		const d = deps({ limiter })
		expect((await handleInquiry(post(valid), d)).status).toBe(200)
		expect((await handleInquiry(post(valid), d)).status).toBe(200)
		const third = await handleInquiry(post(valid), d)
		expect(third.status).toBe(429)
		expect(third.headers.get('access-control-allow-origin')).toBe(SITE)
		expect(
			(await handleInquiry(post(valid, SITE, '203.0.113.2'), d)).status
		).toBe(200)
	})
})

describe('inquiryEmail', () => {
	it('escapes the HTML', () => {
		const parsed = parseInquiry({ ...valid, company: '<b>Acme</b>' })!
		const { subject, html, text } = inquiryEmail(parsed, null)
		expect(subject).toBe('[Sales] <b>Acme</b> — asap')
		expect(html).toContain('&lt;b&gt;Acme&lt;/b&gt;')
		expect(text).toContain('Timeline: Lo antes posible')
		expect(text).toContain('Firmas/mes: 10k')
	})
})
