import {
	verifySignatureClient,
	type ClientVerifyCountry,
	type ClientVerifyResult,
} from '#/lib/verify-client'

/**
 * Verifying a signature in the browser, with every country it knows: the
 * ones of `verify-client.ts` and Honduras. Honduras is here, and not there,
 * because that file is a byte-for-byte copy of ../sign-old's and of the one
 * Sello's site runs, which doesn't show Honduras.
 *
 * Honduras is provisional until the SAR publishes its protocols («Sello
 * provisional v1»), as the API's signer, `countries/hn/provisional.go`, with
 * which this changes: a compact JWS with RS256 over the whole JSON, the
 * signing certificate first in the header's `x5c`.
 */

export type BrowserVerifyCountry = ClientVerifyCountry | 'HN'

export interface BrowserVerifyResult extends Omit<
	ClientVerifyResult,
	'country'
> {
	country?: BrowserVerifyCountry
}

type Fields = Record<string, unknown>

/** The `tipo` that tells an annulment from the numbered documents. */
const HN_ANNULMENT = 'ANULACION'

const RSA_SHA256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }

/**
 * Verifies `signed` without sending it anywhere. A JWS that carries its
 * certificate in `x5c` is Honduras's; the rest, what `verify-client.ts`
 * knows. A JWS of El Salvador needs `certificate`; what carries its own
 * doesn't, and then `valid` says that the document is as that certificate
 * signed it, not whose the certificate is. With the issuer's in
 * `certificate`, it has to be that one's key.
 */
export async function verifyInBrowser(
	signed: string,
	certificate?: string
): Promise<BrowserVerifyResult> {
	return carriesCertificate(signed)
		? verifyHonduras(signed, certificate)
		: verifySignatureClient(signed, certificate)
}

/** Whether `signed` is a JWS with its signer's certificate in it. */
export function carriesCertificate(signed: string): boolean {
	const header = jwsHeader(signed)
	return header !== null && 'x5c' in header
}

async function verifyHonduras(
	signed: string,
	certificate?: string
): Promise<BrowserVerifyResult> {
	try {
		const header = jwsHeader(signed)
		const [head, body, signature] = signed.trim().split('.')
		if (header?.alg !== 'RS256') {
			return failure(`Unsupported algorithm: ${String(header?.alg)}`)
		}
		if ('crit' in header) return failure('Unsupported critical header')
		const chain = header.x5c
		if (!Array.isArray(chain) || typeof chain[0] !== 'string') {
			return failure('No certificate in x5c')
		}
		const spki = publicKeyOf(fromBase64(chain[0]))
		const key = await crypto.subtle.importKey('spki', spki, RSA_SHA256, false, [
			'verify',
		])
		const valid =
			(await crypto.subtle.verify(
				RSA_SHA256,
				key,
				fromBase64url(signature),
				new TextEncoder().encode(`${head}.${body}`)
			)) &&
			(!certificate?.trim() ||
				equal(spki, publicKeyOf(fromPem(certificate.trim()))))

		const text = new TextDecoder().decode(fromBase64url(body))
		const payload = parse(text) ?? text
		return { valid, payload, kind: 'jwt', country: 'HN', ...identify(payload) }
	} catch (error) {
		return failure(
			error instanceof Error ? error.message : 'Verification failed'
		)
	}
}

const failure = (error: string): BrowserVerifyResult => ({
	valid: false,
	payload: null,
	error,
})

/**
 * The id and the type of a document of Honduras, as the API answers them:
 * of the Factura and its notes, `caee` and `tipoDocumento`; of an annulment,
 * `codigoAnulacion` and its `tipo`.
 */
function identify(
	payload: unknown
): Pick<BrowserVerifyResult, 'documentId' | 'documentType'> {
	const fields = isFields(payload) ? payload : {}
	const annulment = fields.tipo === HN_ANNULMENT
	return {
		documentId: stringOf(annulment ? fields.codigoAnulacion : fields.caee),
		documentType: stringOf(annulment ? fields.tipo : fields.tipoDocumento),
	}
}

const stringOf = (value: unknown) => (typeof value === 'string' ? value : null)

const isFields = (value: unknown): value is Fields =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

/** The JSON value of `source`, or `undefined` if it isn't JSON. */
function parse(source: string): unknown {
	try {
		return JSON.parse(source)
	} catch {
		return undefined
	}
}

/** The header of a compact JWS, or `null` for anything else. */
function jwsHeader(signed: string): Fields | null {
	const parts = signed.trim().split('.')
	if (parts.length !== 3) return null
	try {
		const header = parse(new TextDecoder().decode(fromBase64url(parts[0])))
		return isFields(header) ? header : null
	} catch {
		return null
	}
}

const fromBase64 = (value: string) =>
	Uint8Array.from(atob(value), (c) => c.charCodeAt(0))

const fromBase64url = (value: string) =>
	fromBase64(value.replace(/-/g, '+').replace(/_/g, '/'))

/** The DER of the first certificate of a PEM. */
function fromPem(pem: string): Uint8Array {
	const block = pem.match(
		/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/
	)
	if (!block) throw new Error('Unsupported certificate format')
	return fromBase64(block[1].replace(/\s/g, ''))
}

const equal = (a: Uint8Array, b: Uint8Array) =>
	a.length === b.length && a.every((byte, i) => byte === b[i])

/**
 * The SubjectPublicKeyInfo of an X.509 certificate, which Web Crypto doesn't
 * read by itself. In its TBSCertificate (RFC 5280, §4.1), it comes after the
 * version (tagged [0], absent in v1), the serial number, the signature
 * algorithm, the issuer, the validity and the subject.
 */
function publicKeyOf(der: Uint8Array): Uint8Array<ArrayBuffer> {
	const certificate = derElements(der).at(0)
	const tbs = certificate && derElements(certificate.content).at(0)
	const fields = tbs ? derElements(tbs.content) : []
	const spki = fields.at(fields.at(0)?.tag === 0xa0 ? 6 : 5)
	if (spki?.tag !== 0x30) throw new Error('Invalid X.509 certificate')
	return new Uint8Array(spki.element)
}

interface DerElement {
	tag: number
	/** The whole element, with its tag and its length. */
	element: Uint8Array
	content: Uint8Array
}

/** The DER elements that follow one another in `bytes`. */
function derElements(bytes: Uint8Array): DerElement[] {
	const elements: DerElement[] = []
	for (let start = 0; start < bytes.length;) {
		let at = start + 2
		let length = bytes[start + 1]
		if (length & 0x80) {
			const octets = length & 0x7f
			length = 0
			for (let i = 0; i < octets; i++) length = length * 256 + bytes[at++]
		}
		const end = at + length
		// Also NaN, of a length cut short.
		if (!(end <= bytes.length)) throw new Error('Invalid X.509 certificate')
		elements.push({
			tag: bytes[start],
			element: bytes.subarray(start, end),
			content: bytes.subarray(at, end),
		})
		start = end
	}
	return elements
}
