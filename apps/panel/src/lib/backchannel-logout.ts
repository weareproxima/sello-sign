/**
 * OpenID Connect Back-Channel Logout 1.0: the provider people sign in with
 * (in the cloud, Sello's account) tells the panel that someone's session
 * there ended, because they signed out, their account was suspended or it was
 * deleted, and the panel ends that person's sessions.
 *
 * The provider posts it from its server, without a cookie: the logout token
 * it signs is the only credential. Tested in `backchannel-logout.test.ts`; the
 * route is `routes/oidc.backchannel-logout.ts`.
 *
 * What it doesn't end: a token for the API already in a browser, which the
 * API accepts until it expires (`TOKEN_LIFETIME`, 15 minutes).
 */

import {
	createRemoteJWKSet,
	errors,
	jwtVerify,
	type JWTVerifyGetKey,
} from 'jose'
import type { OidcConfig } from './config'
import type { Database } from './database'

/** The event a logout token carries (§2.4). */
const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout'

/**
 * How long reading the provider's keys may take, for each of its two
 * requests. The provider waits for the answer too: Sello's gives up at 5 s.
 */
const KEYS_TIMEOUT_MS = 2_000

/**
 * How far apart the provider's clock and this one may be. The notice comes
 * once and right after it's signed: a second of difference can't lose it.
 */
const CLOCK_TOLERANCE_S = 30

/** The provider's keys couldn't be read: not a verdict on the token. */
export class KeysUnavailable extends Error {}

/** What a logout token came to. */
export type LogoutToken =
	{ ok: true; sub: string } | { ok: false; reason: string }

/**
 * Verifies a logout token (§2.6): signed with the provider's keys, issued by
 * it to this client, recent, with the logout event and no nonce (an ID token
 * has one). It has to say who (`sub`): the panel doesn't keep which of its
 * sessions came from which of the provider's, so a `sid` alone names nobody.
 * Throws `KeysUnavailable` when the keys can't be read.
 */
export async function verifyLogoutToken(
	oidc: Pick<OidcConfig, 'issuer' | 'clientId'>,
	token: string,
	keys: JWTVerifyGetKey
): Promise<LogoutToken> {
	try {
		const { payload } = await jwtVerify(token, reading(keys), {
			// The configuration drops the slash some issuers end with, and
			// theirs keeps it.
			issuer: [oidc.issuer, `${oidc.issuer}/`],
			audience: oidc.clientId,
			maxTokenAge: '5 minutes',
			clockTolerance: CLOCK_TOLERANCE_S,
		})
		const events = payload.events
		if (!events || typeof events !== 'object' || !(LOGOUT_EVENT in events)) {
			return { ok: false, reason: 'no logout event' }
		}
		if ('nonce' in payload) return { ok: false, reason: 'has a nonce' }
		if (!payload.sub) return { ok: false, reason: 'no sub' }
		return { ok: true, sub: payload.sub }
	} catch (error) {
		if (error instanceof errors.JOSEError) {
			return { ok: false, reason: error.code }
		}
		throw error
	}
}

/**
 * `keys`, telling apart a token whose key the provider doesn't have (jose's
 * own error, a verdict on the token) from a provider that didn't answer.
 */
function reading(keys: JWTVerifyGetKey): JWTVerifyGetKey {
	return async (header, token) => {
		try {
			return await keys(header, token)
		} catch (error) {
			if (
				error instanceof errors.JWKSNoMatchingKey ||
				error instanceof errors.JWKSMultipleMatchingKeys ||
				error instanceof errors.JOSENotSupported
			) {
				throw error
			}
			throw new KeysUnavailable('could not read the provider keys', {
				cause: error,
			})
		}
	}
}

/**
 * The provider's keys, found through its discovery document and kept for the
 * process (jose reads them again when they age or a new one appears). Only
 * what was already read is kept, never the pending request: on Workers a
 * request can't wait for another's.
 */
let known: { issuer: string; keys: JWTVerifyGetKey } | null = null

export async function providerKeys(
	issuer: string,
	fetcher: typeof fetch = fetch
): Promise<JWTVerifyGetKey> {
	if (known?.issuer === issuer) return known.keys
	let jwksUri: URL
	try {
		const res = await fetcher(`${issuer}/.well-known/openid-configuration`, {
			signal: AbortSignal.timeout(KEYS_TIMEOUT_MS),
		})
		if (!res.ok) throw new Error(`discovery answered ${res.status}`)
		const doc = (await res.json()) as { issuer?: string; jwks_uri?: string }
		if (doc.issuer?.replace(/\/+$/, '') !== issuer || !doc.jwks_uri) {
			throw new Error('discovery does not describe this issuer')
		}
		jwksUri = new URL(doc.jwks_uri)
	} catch (error) {
		throw new KeysUnavailable('could not read the provider discovery', {
			cause: error,
		})
	}
	const keys = createRemoteJWKSet(jwksUri, { timeoutDuration: KEYS_TIMEOUT_MS })
	known = { issuer, keys }
	return keys
}

/**
 * Ends the panel's sessions of the person the provider calls `sub`: all of
 * them, on every device. How many there were; 0 for someone who never came
 * in here.
 */
export async function endSessionsOf(
	database: Pick<Database, 'query'>,
	schema: string,
	providerId: string,
	sub: string
): Promise<number> {
	const ended = await database.query(
		`delete from ${schema}."session" s using ${schema}."account" a
		where a."providerId" = $1 and a."accountId" = $2
			and s."userId" = a."userId"`,
		[providerId, sub]
	)
	return ended.rowCount ?? 0
}

type Deps = {
	/** The provider, or `null` when there is none: then there's no such route. */
	oidc: OidcConfig | null
	keys: (issuer: string) => Promise<JWTVerifyGetKey>
	endSessions: (providerId: string, sub: string) => Promise<number>
}

/** Nothing about a logout may be cached (§2.8). */
const answer = (status: number) =>
	new Response(null, { status, headers: { 'cache-control': 'no-store' } })

/**
 * `POST /oidc/backchannel-logout`, a form with `logout_token`: 200 once the
 * sessions ended, 400 for a token that doesn't verify (§2.8), 503 when the
 * provider's keys couldn't be read. Only counts and reasons go to the log,
 * never the token nor who it was.
 */
export async function handleBackchannelLogout(
	request: Request,
	{ oidc, keys, endSessions }: Deps
): Promise<Response> {
	if (!oidc) return answer(404)
	const form = await request.formData().catch(() => null)
	const token = form?.get('logout_token')
	if (typeof token !== 'string' || !token) return answer(400)
	let verified: LogoutToken
	try {
		verified = await verifyLogoutToken(oidc, token, await keys(oidc.issuer))
	} catch (error) {
		if (!(error instanceof KeysUnavailable)) throw error
		console.error(
			JSON.stringify({
				msg: 'back-channel logout: provider keys unavailable',
				error: error.message,
				cause: String(error.cause),
			})
		)
		return answer(503)
	}
	if (!verified.ok) {
		console.warn(
			JSON.stringify({
				msg: 'back-channel logout: token refused',
				reason: verified.reason,
			})
		)
		return answer(400)
	}
	const ended = await endSessions(oidc.providerId, verified.sub)
	console.info(JSON.stringify({ msg: 'back-channel logout', ended }))
	return answer(200)
}
