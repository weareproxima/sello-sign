import { describe, expect, it } from 'vitest'
import { SUPPORT_EMAIL, supportMailto } from './help'

/** The parts of a `mailto:`, decoded as a mail client does (a `+` stays). */
function read(href: string) {
	const [to, query] = href.replace(/^mailto:/, '').split('?')
	const fields = Object.fromEntries(
		query.split('&').map((f) => {
			const at = f.indexOf('=')
			return [f.slice(0, at), decodeURIComponent(f.slice(at + 1))]
		})
	)
	return { to, fields }
}

describe('supportMailto', () => {
	it('says which space it is about', () => {
		expect(
			read(supportMailto({ id: 'w1', name: 'Pérez & Hijos + Cía? #1' }))
		).toEqual({
			to: SUPPORT_EMAIL,
			fields: {
				subject: 'Ayuda con Sello Sign: Pérez & Hijos + Cía? #1',
				body: '\r\n\r\nEspacio: Pérez & Hijos + Cía? #1 (w1)',
			},
		})
	})

	it('is an ordinary message without one', () => {
		expect(read(supportMailto(null))).toEqual({
			to: SUPPORT_EMAIL,
			fields: { subject: 'Ayuda con Sello Sign' },
		})
	})
})
