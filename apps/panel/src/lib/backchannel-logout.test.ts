import { randomBytes } from 'node:crypto'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import pg from 'pg'
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'
import {
	KeysUnavailable,
	endSessionsOf,
	handleBackchannelLogout,
	providerKeys,
	verifyLogoutToken,
} from './backchannel-logout'
import type { OidcConfig } from './config'

const oidc: OidcConfig = {
	providerId: 'sello',
	name: 'Sello',
	issuer: 'https://account.example',
	clientId: 'sign-panel',
	clientSecret: 'secret',
	only: true,
}
const LOGOUT = { 'http://schemas.openid.net/event/backchannel-logout': {} }

/** A provider: its public keys and what it signs, as Sello's IdP does. */
async function provider() {
	const { privateKey, publicKey } = await generateKeyPair('EdDSA')
	const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA' }
	const sign = (
		claims: Record<string, unknown>,
		over: { iss?: string; aud?: string; age?: number; kid?: string } = {}
	) => {
		const iat = Math.floor(Date.now() / 1000) - (over.age ?? 0)
		return new SignJWT(claims)
			.setProtectedHeader({
				alg: 'EdDSA',
				kid: over.kid ?? 'k1',
				typ: 'logout+jwt',
			})
			.setIssuer(over.iss ?? oidc.issuer)
			.setAudience(over.aud ?? oidc.clientId)
			.setIssuedAt(iat)
			.setExpirationTime(iat + 120)
			.setJti('jti-1')
			.sign(privateKey)
	}
	return {
		sign,
		jwks: { keys: [jwk] },
		keys: createLocalJWKSet({ keys: [jwk] }),
	}
}

let sello: Awaited<ReturnType<typeof provider>>
beforeAll(async () => {
	sello = await provider()
})
beforeEach(() => {
	for (const level of ['info', 'warn', 'error'] as const) {
		vi.spyOn(console, level).mockImplementation(() => {})
	}
})
afterEach(() => vi.restoreAllMocks())

describe('verifyLogoutToken', () => {
	const verify = (token: string) => verifyLogoutToken(oidc, token, sello.keys)

	it('takes a logout token the provider signed for this client', async () => {
		const token = await sello.sign({ sub: 'ana', sid: 's1', events: LOGOUT })
		expect(await verify(token)).toEqual({ ok: true, sub: 'ana' })
	})

	it('takes one from a clock a little ahead, or an issuer with its slash', async () => {
		const claims = { sub: 'ana', events: LOGOUT }
		for (const over of [{ age: -20 }, { iss: `${oidc.issuer}/` }]) {
			const token = await sello.sign(claims, over)
			expect(await verify(token), JSON.stringify(over)).toEqual({
				ok: true,
				sub: 'ana',
			})
		}
	})

	it('refuses one for another client, from another issuer or old', async () => {
		const claims = { sub: 'ana', events: LOGOUT }
		for (const over of [
			{ aud: 'other-client' },
			{ iss: 'https://evil.example' },
			{ iss: `${oidc.issuer}//` },
			{ age: 151 },
			{ age: -40 },
		]) {
			const token = await sello.sign(claims, over)
			expect(await verify(token), JSON.stringify(over)).toMatchObject({
				ok: false,
			})
		}
	})

	it('refuses an ID token passed off as one', async () => {
		expect(await verify(await sello.sign({ sub: 'ana' }))).toEqual({
			ok: false,
			reason: 'no logout event',
		})
		expect(
			await verify(await sello.sign({ sub: 'ana', nonce: 'n', events: LOGOUT }))
		).toEqual({ ok: false, reason: 'has a nonce' })
	})

	it('refuses one that names nobody', async () => {
		expect(
			await verify(await sello.sign({ sid: 's1', events: LOGOUT }))
		).toEqual({ ok: false, reason: 'no sub' })
	})

	it("refuses another's signature, an unknown key, none and garbage", async () => {
		const claims = { sub: 'ana', events: LOGOUT }
		const other = await provider()
		const encode = (v: object) =>
			Buffer.from(JSON.stringify(v)).toString('base64url')
		const iat = Math.floor(Date.now() / 1000)
		const unsigned = `${encode({ alg: 'none' })}.${encode({
			...claims,
			iss: oidc.issuer,
			aud: oidc.clientId,
			iat,
		})}.`
		for (const token of [
			await other.sign(claims),
			await sello.sign(claims, { kid: 'k2' }),
			unsigned,
			'garbage',
		]) {
			expect(await verify(token)).toMatchObject({ ok: false })
		}
	})

	it("doesn't blame the token when the keys can't be read", async () => {
		const token = await sello.sign({ sub: 'ana', events: LOGOUT })
		await expect(
			verifyLogoutToken(oidc, token, async () => {
				throw new TypeError('fetch failed')
			})
		).rejects.toBeInstanceOf(KeysUnavailable)
	})
})

describe('providerKeys', () => {
	it('asks discovery until it answers, then keeps the keys', async () => {
		// An issuer of its own: the module remembers the last one.
		const issuer = 'https://keys.example'
		const fetcher = vi
			.fn<typeof fetch>()
			.mockRejectedValueOnce(new TypeError('fetch failed'))
			.mockResolvedValueOnce(new Response('', { status: 502 }))
			.mockResolvedValueOnce(
				Response.json({ issuer: 'https://evil.example', jwks_uri: 'https://x' })
			)
			.mockResolvedValueOnce(
				Response.json({ issuer, jwks_uri: `${issuer}/jwks` })
			)
		for (let i = 0; i < 3; i++) {
			await expect(providerKeys(issuer, fetcher)).rejects.toBeInstanceOf(
				KeysUnavailable
			)
		}
		const keys = await providerKeys(issuer, fetcher)
		expect(await providerKeys(issuer, fetcher)).toBe(keys)
		expect(fetcher).toHaveBeenCalledTimes(4)
		expect(fetcher.mock.calls[0]?.[0]).toBe(
			`${issuer}/.well-known/openid-configuration`
		)
	})

	it('takes a provider whose issuer ends with a slash', async () => {
		const issuer = 'https://slash.example'
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValue(
				Response.json({ issuer: `${issuer}/`, jwks_uri: `${issuer}/jwks` })
			)
		await expect(providerKeys(issuer, fetcher)).resolves.toBeTypeOf('function')
	})
})

describe('handleBackchannelLogout', () => {
	const post = (body: BodyInit | null) =>
		new Request('https://sign.example/oidc/backchannel-logout', {
			method: 'POST',
			body,
		})
	const form = (token: string) => new URLSearchParams({ logout_token: token })
	const deps = () => ({
		oidc: oidc as OidcConfig | null,
		keys: async () => sello.keys,
		endSessions: vi.fn(async () => 2),
	})

	it("ends the person's sessions and answers 200, uncached", async () => {
		const d = deps()
		const token = await sello.sign({ sub: 'ana', events: LOGOUT })
		const res = await handleBackchannelLogout(post(form(token)), d)
		expect(res.status).toBe(200)
		expect(res.headers.get('cache-control')).toBe('no-store')
		expect(d.endSessions).toHaveBeenCalledExactlyOnceWith('sello', 'ana')
	})

	it('answers 400, ending nothing, to anything else', async () => {
		const d = deps()
		const idToken = await sello.sign({ sub: 'ana' })
		for (const body of [null, '{}', form(''), form('garbage'), form(idToken)]) {
			const res = await handleBackchannelLogout(post(body), d)
			expect(res.status).toBe(400)
			expect(res.headers.get('cache-control')).toBe('no-store')
		}
		expect(d.endSessions).not.toHaveBeenCalled()
	})

	it('answers 503 when the provider does not answer', async () => {
		const d = deps()
		const token = await sello.sign({ sub: 'ana', events: LOGOUT })
		const res = await handleBackchannelLogout(post(form(token)), {
			...d,
			keys: async () => {
				throw new KeysUnavailable('down')
			},
		})
		expect(res.status).toBe(503)
		expect(d.endSessions).not.toHaveBeenCalled()
	})

	it('is not there without a provider', async () => {
		const res = await handleBackchannelLogout(post(form('x')), {
			...deps(),
			oidc: null,
		})
		expect(res.status).toBe(404)
	})

	it('never logs the token nor who it was', async () => {
		const token = await sello.sign({ sub: 'ana-sub', events: LOGOUT })
		const refused = await sello.sign({ sub: 'ana-sub' })
		await handleBackchannelLogout(post(form(token)), deps())
		await handleBackchannelLogout(post(form(refused)), deps())
		const lines = [console.info, console.warn, console.error]
			.flatMap((log) => vi.mocked(log).mock.calls)
			.join('\n')
		expect(lines).toContain('back-channel logout')
		for (const secret of ['ana-sub', token, refused]) {
			expect(lines).not.toContain(secret)
		}
	})
})

/**
 * The deletion itself, against POSTGRES_TEST_URL (see
 * `password-attempts.test.ts`), in a schema of its own that it drops at the
 * end. Without the variable, skipped.
 */
const url = process.env.POSTGRES_TEST_URL
describe.skipIf(!url)('endSessionsOf', () => {
	const schema = `bl_test_${randomBytes(4).toString('hex')}`
	let pool: pg.Pool

	beforeAll(async () => {
		pool = new pg.Pool({ connectionString: url })
		await pool.query(`create schema ${schema}`)
		await pool.query(
			`create table ${schema}."account" ("accountId" text, "providerId" text, "userId" text)`
		)
		await pool.query(
			`create table ${schema}."session" (id text primary key, "userId" text)`
		)
		await pool.query(
			`insert into ${schema}."account" values
				('sub-ana', 'sello', 'ana'), ('ana', 'credential', 'ana'),
				('sub-beto', 'sello', 'beto'), ('sub-ana', 'other', 'carla')`
		)
		await pool.query(
			`insert into ${schema}."session" values
				('a1', 'ana'), ('a2', 'ana'), ('b1', 'beto'), ('c1', 'carla')`
		)
	})
	afterAll(async () => {
		await pool?.query(`drop schema if exists ${schema} cascade`)
		await pool?.end()
	})

	it("ends all of that person's sessions and nobody else's", async () => {
		expect(await endSessionsOf(pool, schema, 'sello', 'nobody')).toBe(0)
		expect(await endSessionsOf(pool, schema, 'sello', 'sub-ana')).toBe(2)
		const left = await pool.query(
			`select id from ${schema}."session" order by id`
		)
		expect(left.rows.map((r) => r.id)).toEqual(['b1', 'c1'])
		expect(await endSessionsOf(pool, schema, 'sello', 'sub-ana')).toBe(0)
	})
})
