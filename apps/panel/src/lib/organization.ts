import { useQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { api } from './api'

export const organizationKey = (workspaceId: string, organizationId: string) =>
	['organization', workspaceId, organizationId] as const

/** What an organization's contact e-mail is for (`internal/notices` of the
 * API), in the two forms that ask for it. */
export const CONTACT_EMAIL_HELP =
	'Recibe un aviso cuando un certificado de la organización está por vencer, además de quien administra el espacio.'

/** The organization the address names. */
export function useOrganization() {
	const { workspaceId, organizationId } = useParams({
		from: '/_app/w/$workspaceId/organizations/$organizationId',
	})
	const query = useQuery({
		queryKey: organizationKey(workspaceId, organizationId),
		queryFn: () => api.organization(workspaceId, organizationId),
	})
	return { workspaceId, organizationId, ...query }
}
