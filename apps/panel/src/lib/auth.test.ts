import { getAuthTables } from 'better-auth/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// Loaded here once: what each test imports again is only the panel's modules.
import './auth'

const ISSUER = 'https://account.example'

beforeEach(() => {
	for (const [key, value] of Object.entries({
		DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
		BETTER_AUTH_SECRET: 'only-for-this-test-only-for-this-test',
		BETTER_AUTH_URL: 'https://sign.example',
		OIDC_ISSUER: ISSUER,
		OIDC_CLIENT_ID: 'sign-panel',
		OIDC_CLIENT_SECRET: 'secret',
	})) {
		vi.stubEnv(key, value)
	}
	// A new isolate: no better-auth yet.
	vi.resetModules()
})
afterEach(() => {
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

/** What never ends: a read cancelled with the request that started it. */
const never = () => new Promise<never>(() => {})

const discovery = async () =>
	Response.json({
		issuer: ISSUER,
		authorization_endpoint: `${ISSUER}/authorize`,
		token_endpoint: `${ISSUER}/token`,
		jwks_uri: `${ISSUER}/jwks`,
		id_token_signing_alg_values_supported: ['EdDSA'],
	})

describe('getDatabase', () => {
	it("doesn't start better-auth, which reads the provider's discovery", async () => {
		const { getAuth, getDatabase } = await import('./auth')
		const fetcher = vi.fn(never)
		vi.stubGlobal('fetch', fetcher)

		const database = getDatabase()
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(fetcher).not.toHaveBeenCalled()

		const auth = getAuth()
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalled())
		expect(getDatabase()).toBe(database)
		// In Node it's one for the process, started or not.
		expect(getAuth()).toBe(auth)
	})
})

describe('getAuth on Workers', () => {
	const fetcher = vi.fn<() => Promise<Response>>()
	beforeEach(() => {
		fetcher.mockReset().mockImplementation(discovery)
		vi.stubGlobal('fetch', fetcher)
		vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
	})

	/** An isolate, whose database answers `connect` as told. */
	async function isolate() {
		const { getAuth } = await import('./auth')
		const { Database, withRequestDatabase } = await import('./database')
		const connect = vi.spyOn(Database.prototype, 'connect')
		return {
			getAuth,
			connect,
			/** Runs `work` as one request. */
			async request<T>(work: () => T | Promise<T>): Promise<T> {
				let result: T
				await withRequestDatabase(async () => {
					result = await work()
					return new Response(null)
				})
				return result!
			},
		}
	}

	/** A connection to a database with better-auth's tables. */
	function migrated(auth: { options: object }) {
		const rows = Object.values(getAuthTables(auth.options)).flatMap((table) =>
			[
				'id',
				...Object.entries(table.fields).map(([k, f]) => f.fieldName || k),
			].map((column) => ({
				column,
				table: table.modelName,
				table_type: 'r',
				schema: 'auth',
				type: 'text',
				type_schema: 'pg_catalog',
			}))
		)
		return {
			query: async (query: { text?: string } | string) => {
				const text = typeof query === 'string' ? query : query.text
				return {
					command: 'SELECT',
					rowCount: 0,
					rows: text?.includes('pg_attribute') ? rows : [],
				}
			},
			release: () => {},
		} as never
	}

	it('is one for the whole request', async () => {
		const { getAuth, connect, request } = await isolate()
		connect.mockImplementation(never)
		await request(async () => {
			const auth = getAuth()
			expect(getAuth()).toBe(auth)
			await vi.waitFor(() => expect(connect).toHaveBeenCalled())
		})
	})

	it("doesn't wait for a discovery that left with its request", async () => {
		const { getAuth, connect, request } = await isolate()
		connect.mockImplementation(never)
		fetcher.mockImplementationOnce(never)

		const gone = await request(() => ({ auth: getAuth() }))
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
		const next = await request(async () => {
			const auth = getAuth()
			await auth.$context
			return { auth }
		})
		expect(next.auth).not.toBe(gone.auth)
	})

	it("doesn't wait for a schema check that left with its request", async () => {
		const { getAuth, connect, request } = await isolate()
		connect.mockImplementationOnce(never)

		const gone = await request(async () => {
			const auth = getAuth()
			await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1))
			return { auth }
		})
		connect.mockResolvedValue(migrated(gone.auth))
		await request(async () => {
			expect(getAuth()).not.toBe(gone.auth)
			await (await getAuth().$context).checkSchema?.()
		})
	})

	it('is the same for every request once one has started', async () => {
		const { getAuth, connect, request } = await isolate()
		const first = await request(async () => {
			const auth = getAuth()
			connect.mockResolvedValue(migrated(auth))
			await (await auth.$context).checkSchema?.()
			return { auth }
		})
		fetcher.mockClear()
		const second = await request(() => ({ auth: getAuth() }))
		expect(second.auth).toBe(first.auth)
		expect(fetcher).not.toHaveBeenCalled()
	})

	it("doesn't keep one that couldn't start", async () => {
		const { getAuth, connect, request } = await isolate()
		connect.mockRejectedValue(new Error('unreachable'))
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const failed = await request(async () => {
			const auth = getAuth()
			const context = await auth.$context
			await expect(context.checkSchema?.()).rejects.toThrow('unreachable')
			return { auth }
		})
		connect.mockReset().mockImplementation(never)
		await request(async () => {
			expect(getAuth()).not.toBe(failed.auth)
			await vi.waitFor(() => expect(connect).toHaveBeenCalled())
		})
	})

	it("doesn't keep one left without its provider", async () => {
		const { getAuth, connect, request } = await isolate()
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const start = () =>
			request(async () => {
				const auth = getAuth()
				connect.mockResolvedValue(migrated(auth))
				const { checkSchema, socialProviders } = await auth.$context
				await checkSchema?.()
				return { auth, providers: socialProviders.map(({ id }) => id) }
			})

		fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }))
		const without = await start()
		expect(without.providers).toEqual([])
		const next = await start()
		expect(next.providers).toEqual(['oidc'])
		expect((await start()).auth).toBe(next.auth)
	})
})
