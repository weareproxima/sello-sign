/**
 * How an attempt to sign ended, as the log tells it. The API logs what
 * wasn't signed with the problem it answered (`error` of `SignatureEntry`);
 * here, each one in a few words for a table. Its `detail` is the long
 * version, as whoever asked read it.
 *
 * Pure: `signature-status.test.ts` tests it.
 */
import type { SignatureEntry, SignatureStatus } from './api'

/** The log's filter by how it ended. */
export const STATUS_FILTERS: [SignatureStatus, string][] = [
	['signed', 'Firmadas'],
	['failed', 'Fallidas'],
]

/** The problems signing answers (`POST /signatures` in the contract). */
const FAILURES: Record<string, string> = {
	'certificate-expired': 'Certificado vencido',
	'certificate-not-active': 'Sin certificado activo',
	'invalid-certificate': 'Certificado no válido',
	'invalid-document': 'Documento no válido',
	'invalid-request': 'Solicitud no válida',
	'unsupported-content-type': 'Tipo de contenido no admitido',
	'payload-too-large': 'Documento demasiado grande',
	'country-not-enabled': 'País no disponible',
	'country-not-implemented': 'País no disponible',
	'rate-limited': 'Límite por minuto',
	'monthly-limit-reached': 'Límite del mes',
	'workspace-closed': 'Espacio cerrado',
	internal: 'Error de Sello Sign',
}

/** Why it wasn't signed, in a few words; `null` if it was. */
export function failureLabel(
	entry: Pick<SignatureEntry, 'error'>
): string | null {
	if (!entry.error) return null
	return FAILURES[entry.error.type] ?? 'No se firmó'
}
