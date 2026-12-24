/** Where «Ayuda» leads (`components/help-dialog.tsx`). */

/** Sello's public mailbox (`marca.email` of `../sello/packages/ui`): who
 * answers for the cloud. */
export const SUPPORT_EMAIL = 'hola@sello.tax'

/** The project's issues: where a self-hosted install asks. */
export const ISSUES_URL = 'https://github.com/weareproxima/sello-sign/issues'

/**
 * A message to `SUPPORT_EMAIL` begun with the space it's about, which the
 * person sees and may delete: its id is what finds it, and names repeat.
 */
export function supportMailto(
	space: { id: string; name: string } | null
): string {
	const subject = 'Ayuda con Sello Sign'
	const fields = [
		['subject', space ? `${subject}: ${space.name}` : subject],
		...(space
			? [['body', `\r\n\r\nEspacio: ${space.name} (${space.id})`]]
			: []),
	]
	return `mailto:${SUPPORT_EMAIL}?${fields
		.map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
		.join('&')}`
}
