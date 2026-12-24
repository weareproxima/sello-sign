import { createFileRoute } from '@tanstack/react-router'
import { getDatabase } from '#/lib/auth'
import { AUTH_SCHEMA } from '#/lib/auth-options'
import {
	endSessionsOf,
	handleBackchannelLogout,
	providerKeys,
} from '#/lib/backchannel-logout'
import { readConfig } from '#/lib/config'
import { serverEnv } from '#/lib/env'

/**
 * `POST /oidc/backchannel-logout`: the provider says someone's session there
 * ended (`lib/backchannel-logout.ts`). It's the `backchannel_logout_uri` of
 * the panel's client at the provider (docs/deploy.md, step 4).
 */
export const Route = createFileRoute('/oidc/backchannel-logout')({
	server: {
		handlers: {
			POST: ({ request }) =>
				handleBackchannelLogout(request, {
					oidc: readConfig(serverEnv()).oidc,
					keys: (issuer) => providerKeys(issuer),
					endSessions: (providerId, sub) =>
						endSessionsOf(getDatabase(), AUTH_SCHEMA, providerId, sub),
				}),
		},
	},
})
