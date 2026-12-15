import { readFileSync } from 'node:fs'
import { createPrivateKey, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { carriesCertificate, verifyInBrowser } from './verify-browser'

// The reference signatures of the API (tools/vectors), the same its Go
// signers have to write.
const testdata = new URL(
	'../../../api/internal/signing/testdata/',
	import.meta.url
)
const read = (path: string) => readFileSync(new URL(path, testdata), 'utf8')
const vector = (name: string) => ({
	document: JSON.parse(read(`vectors/hn/${name}.in.json`)) as unknown,
	signed: read(`vectors/hn/${name}.out.jws`),
})
const certificate = read('vectors/hn/cert.pem')

const base64url = (value: unknown) =>
	Buffer.from(JSON.stringify(value)).toString('base64url')
const header = (signed: string) =>
	JSON.parse(Buffer.from(signed.split('.')[0], 'base64url').toString()) as {
		alg: string
		x5c: string[]
	}
/** A JWS RS256 of the fixture key, with whatever header. */
function jws(head: unknown, payload: unknown): string {
	const input = `${base64url(head)}.${base64url(payload)}`
	const key = createPrivateKey(read('key.pem'))
	return `${input}.${sign('sha256', Buffer.from(input), key).toString('base64url')}`
}

const pemBody = (pem: string) => pem.replace(/-----[^-]+-----|\s/g, '')

/** A certificate of the same RTN and another key, which nobody keeps. */
const OTHER_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIDOjCCAiKgAwIBAgIUUMxxry9lhRQOElaCggapSNgCsc4wDQYJKoZIhvcNAQEL
BQAwPTELMAkGA1UEBhMCSE4xFTATBgNVBAMMDE9UUkEgRU1QUkVTQTEXMBUGA1UE
BRMOMDgwMTE5OTkxMjM0NTYwHhcNMjYwMTAxMDAwMDAwWhcNMzEwMTAxMDAwMDAw
WjA9MQswCQYDVQQGEwJITjEVMBMGA1UEAwwMT1RSQSBFTVBSRVNBMRcwFQYDVQQF
Ew4wODAxMTk5OTEyMzQ1NjCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEB
AJQNJ+fx5qypdvDZPiEacIRVbaAw1ZrEpjNDN5OjvUXnMcEcEMFtiyJcQxuEt3Is
3/NbhY5rwJvIhpa7+ibPdPMiZIDHYOboLdkNIEyCyVxarAWn5kg6Swp6J02fTD3/
Ounafhe/HaAA2hWvP8VcOFtFE5pXeGtVSpGb/BP8tfK3ZeiNYe5oLwfOkeRMQdyB
8dclPheBC03Jc9hGfgBu07/5T0oR5vgnvd88lZHYcSwm9WdlYxHKj/UgYq2M+vi6
EFV/HuxlSDGLU6U74Azg5UNiNGQpWUmZILQZAzDs3dlj4eErcX20SH32bMQhGSFO
RJ2J7jlHJQzVa1iTWt7nwvUCAwEAAaMyMDAwHQYDVR0OBBYEFEHfRdjq/EiTcNk8
C7rMh1uazd4nMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBADCk
55hGPQuB6kaW/2MW87aU/KD+V8N2c86R1Z6pXXk2Vk5dNmLVgLfSal/M3taayoX7
GVqF+mFhjeyehMTsa5wsO9XgcsrD6INUv8am+3totFFaX0SzuFz7TDYUMso+r2Yx
kBKqJAIz8o/yif3T3GRZwNiUgaNQV4wXvSiO9WFsMppQgdwgLYA9WgD2XENfV5aM
HWqR4EGhrIAzHqUnM6Lsa9FugJs1gjaN+O4bRamzilMwe5b8meg3mHSNBxgXWeT0
f6vNtosGA2atqyGKO90lGBCk4z2Aj4mYXaeOJuYz9AeTT4cnHBEcxPyufxptfTdo
oQc7QUxiAO7oBN2BDgk=
-----END CERTIFICATE-----`

const factura = vector('factura')
const { x5c } = header(factura.signed)

describe('verifyInBrowser, Honduras', () => {
	it.each([
		['factura', '5042026121408011999123456000001010000012412345678', '01'],
		['nota-credito', '5042026121408011999123456000001060000000712345678', '06'],
		['nota-debito', '5042026121408011999123456000001070000000312345678', '07'],
		['anulacion', '7D0C2E5A-91B4-4F3E-8A6D-2C5B1E0F9A37', 'ANULACION'],
	])('recognizes %s by the certificate it carries', async (name, id, type) => {
		const { document, signed } = vector(name)
		expect(carriesCertificate(signed)).toBe(true)
		expect(await verifyInBrowser(`\n${signed}\n`)).toEqual({
			valid: true,
			payload: document,
			kind: 'jwt',
			country: 'HN',
			documentId: id,
			documentType: type,
		})
	})

	it('rejects a document changed after it was signed', async () => {
		const [head, , signature] = factura.signed.split('.')
		const changed = base64url({ ...(factura.document as object), numero: '1' })
		const result = await verifyInBrowser(`${head}.${changed}.${signature}`)
		expect(result).toMatchObject({ valid: false, country: 'HN' })
		expect(result.error).toBeUndefined()
	})

	it('rejects a certificate that is not the one that signed', async () => {
		const signed = jws(
			{ alg: 'RS256', typ: 'JOSE', x5c: [pemBody(OTHER_CERTIFICATE)] },
			factura.document
		)
		const result = await verifyInBrowser(signed)
		expect(result).toMatchObject({ valid: false, country: 'HN' })
		expect(result.error).toBeUndefined()
	})

	it('checks it against the certificate it is given', async () => {
		expect(
			await verifyInBrowser(factura.signed, `${certificate}\n`)
		).toMatchObject({ valid: true })
		expect(
			await verifyInBrowser(factura.signed, OTHER_CERTIFICATE)
		).toMatchObject({ valid: false, country: 'HN' })
		expect(await verifyInBrowser(factura.signed, 'x')).toMatchObject({
			valid: false,
			error: 'Unsupported certificate format',
		})
	})

	it('reads only its header: RS256, nothing critical, a certificate', async () => {
		const errors: [unknown, string][] = [
			[{ alg: 'RS512', x5c }, 'Unsupported algorithm: RS512'],
			[{ alg: 'none', x5c }, 'Unsupported algorithm: none'],
			[{ alg: 'RS256', x5c, crit: ['exp'] }, 'Unsupported critical header'],
			[{ alg: 'RS256', x5c: [] }, 'No certificate in x5c'],
			[{ alg: 'RS256', x5c: ['MAA='] }, 'Invalid X.509 certificate'],
		]
		for (const [head, error] of errors) {
			expect(await verifyInBrowser(jws(head, {}))).toMatchObject({
				valid: false,
				error,
			})
		}
	})

	it('names no id of what is not a document of Honduras', async () => {
		expect(
			await verifyInBrowser(jws({ alg: 'RS256', x5c }, { a: 1 }))
		).toMatchObject({ valid: true, documentId: null, documentType: null })
	})
})

describe('verifyInBrowser, the rest', () => {
	it("leaves El Salvador's JWS to verify-client, with its certificate", async () => {
		const signed = read('vectors/sv/dte.out.jws')
		expect(carriesCertificate(signed)).toBe(false)
		expect(await verifyInBrowser(signed)).toMatchObject({ valid: false })
		expect(await verifyInBrowser(signed, read('cert.pem'))).toMatchObject({
			valid: true,
			country: 'SV',
			documentType: '01',
		})
	})

	it('knows no certificate in an XML or in garbage', () => {
		for (const signed of ['<a/>', '', 'a.b', '@@.b.c', 'bnVsbA.b.c']) {
			expect(carriesCertificate(signed)).toBe(false)
		}
	})
})
