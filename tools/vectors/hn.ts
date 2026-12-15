// Signs Honduras's reference documents, provisional until the SAR publishes
// its protocols (docs/rebuild.md, «Honduras»). ../sign-old never signed
// Honduras, so gen.ts can't make these: the reference here is another
// implementation, node:crypto, of what Sello decided —a compact JWS with
// RS256 over the whole JSON, the signing certificate in x5c—. Go's signer
// has to write the same bytes, and the panel's verifier accepts them.
//
// Writes the documents, their signatures and the manifest of
// apps/api/internal/signing/testdata/vectors/hn/; its cert.pem is kept (how
// it was made, in README.md). RSASSA-PKCS1-v1_5 is deterministic: two runs
// give the same bytes.
//
//   bun run hn.ts
import { X509Certificate, sign, verify } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const TESTDATA = new URL(
	'../../apps/api/internal/signing/testdata/',
	import.meta.url
).pathname
const DIR = `${TESTDATA}vectors/hn/`

const key = readFileSync(`${TESTDATA}key.pem`, 'utf8')
const certificate = new X509Certificate(readFileSync(`${DIR}cert.pem`))

const RTN = '08011999123456'
const CAI = '35A1B2-C3D4E5-F6A7B8-C9D0E1-F2A3B4-C5'
const CODE = '12345678'

/** The CAEE: 504, the day, the RTN, the number without its hyphens, a code. */
const caee = (number: string) =>
	`50420261214${RTN}${number.replaceAll('-', '')}${CODE}`

const FACTURA = '000-001-01-00000124'
const CREDITO = '000-001-06-00000007'
const DEBITO = '000-001-07-00000003'

/** What the platform writes of every numbered document. */
const numbered = (type: string, number: string) => ({
	version: 1,
	ambiente: '00',
	tipoDocumento: type,
	numero: number,
	cai: CAI,
	rangoAutorizado: {
		desde: `${number.slice(0, 11)}00000001`,
		hasta: `${number.slice(0, 11)}00005000`,
	},
	fechaLimiteEmision: '2027-06-30',
	caee: caee(number),
	fechaEmision: '2026-12-14T10:30:00-06:00',
	moneda: 'HNL',
	emisor: {
		rtn: RTN,
		nombre: 'Café & Compañía, S. de R.L.',
		establecimiento: '000',
		puntoEmision: '001',
		direccion: {
			departamento: '08',
			municipio: '0801',
			complemento: 'Col. Palmira, Avenida República de Panamá',
		},
	},
	receptor: { nombre: 'Distribuidora Ñandú', rtn: '05011985012345' },
	exoneracion: null,
})

/** A document of one line at 15 %, with its totals. */
const line = (
	descripcion: string,
	importe: string,
	isv15: string,
	total: string,
	totalLetras: string
) => ({
	detalle: [
		{
			linea: 1,
			descripcion,
			cantidad: '1',
			precioUnitario: importe,
			descuento: '0.00',
			isv: '15',
			importe,
		},
	],
	resumen: {
		importeExonerado: '0.00',
		importeExento: '0.00',
		importeGravado15: importe,
		importeGravado18: '0.00',
		descuentos: '0.00',
		isv15,
		isv18: '0.00',
		total,
		totalLetras,
	},
})

const cases: {
	name: string
	note?: string
	document: Record<string, unknown>
	id: string
	type: string
}[] = [
	{
		name: 'factura',
		document: {
			...numbered('01', FACTURA),
			...line(
				'Café molido, 5 lb',
				'300.00',
				'45.00',
				'345.00',
				'TRESCIENTOS CUARENTA Y CINCO LEMPIRAS CON 00/100'
			),
			condicionPago: 'CONTADO',
		},
		id: caee(FACTURA),
		type: '01',
	},
	{
		name: 'nota-credito',
		note: "the document_id is the note's own caee, not that of the Factura it modifies",
		document: {
			...numbered('06', CREDITO),
			...line(
				'Devolución de café molido, 1 lb',
				'60.00',
				'9.00',
				'69.00',
				'SESENTA Y NUEVE LEMPIRAS CON 00/100'
			),
			documentoReferencia: {
				tipoDocumento: '01',
				numero: FACTURA,
				cai: CAI,
				caee: caee(FACTURA),
				fechaEmision: '2026-12-14',
			},
			motivo: 'Devolución de una libra de café',
		},
		id: caee(CREDITO),
		type: '06',
	},
	{
		name: 'nota-debito',
		note: 'of a Factura on paper: the caee of its documentoReferencia is null',
		document: {
			...numbered('07', DEBITO),
			...line(
				'Flete no facturado',
				'100.00',
				'15.00',
				'115.00',
				'CIENTO QUINCE LEMPIRAS CON 00/100'
			),
			documentoReferencia: {
				tipoDocumento: '01',
				numero: '000-001-01-00000042',
				cai: 'A1B2C3-D4E5F6-A7B8C9-D0E1F2-A3B4C5-D6',
				caee: null,
				fechaEmision: '2026-11-03',
			},
			motivo: 'Flete que la factura no incluyó',
		},
		id: caee(DEBITO),
		type: '07',
	},
	{
		name: 'anulacion',
		note: 'told by its tipo: the document_id is its codigoAnulacion, and the caee and tipoDocumento are those of the annulled document',
		document: {
			version: 1,
			ambiente: '00',
			tipo: 'ANULACION',
			codigoAnulacion: '7D0C2E5A-91B4-4F3E-8A6D-2C5B1E0F9A37',
			fechaAnulacion: '2026-12-14T15:45:00-06:00',
			emisor: { rtn: RTN, nombre: 'Café & Compañía, S. de R.L.' },
			documentoAnulado: {
				tipoDocumento: '01',
				numero: FACTURA,
				cai: CAI,
				caee: caee(FACTURA),
				fechaEmision: '2026-12-14T10:30:00-06:00',
			},
		},
		id: '7D0C2E5A-91B4-4F3E-8A6D-2C5B1E0F9A37',
		type: 'ANULACION',
	},
]

const base64url = (text: string) => Buffer.from(text).toString('base64url')
const header = JSON.stringify({
	alg: 'RS256',
	typ: 'JOSE',
	x5c: [certificate.raw.toString('base64')],
})

const manifest = {
	country: 'HN',
	generated_by: 'tools/vectors/hn.ts',
	// Nothing of these signatures depends on it.
	now: '2026-12-14T22:00:00.000Z',
	key: '../../key.pem',
	certificate: 'cert.pem',
	cases: cases.map((c) => {
		const input = `${c.name}.in.json`
		const output = `${c.name}.out.jws`
		// Sent with its whitespace, and signed without it.
		writeFileSync(DIR + input, JSON.stringify(c.document, null, 2))
		const signed = `${base64url(header)}.${base64url(JSON.stringify(c.document))}`
		const signature = sign('sha256', Buffer.from(signed), key)
		writeFileSync(DIR + output, `${signed}.${signature.toString('base64url')}`)
		return {
			name: c.name,
			note: c.note,
			content_type: 'application/json',
			input,
			output,
			document_id: c.id,
			document_type: c.type,
			self_verified: verify(
				'sha256',
				Buffer.from(signed),
				certificate.publicKey,
				signature
			),
			random: '',
			random_calls: [],
		}
	}),
}
writeFileSync(
	`${DIR}manifest.json`,
	JSON.stringify(manifest, null, '\t') + '\n'
)
console.log(`hn: ${manifest.cases.length} signed`)
