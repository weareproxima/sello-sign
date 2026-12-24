import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuth, getDatabase } from './auth'

describe('getDatabase', () => {
	beforeEach(() => {
		for (const [key, value] of Object.entries({
			DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
			BETTER_AUTH_SECRET: 'only-for-this-test-only-for-this-test',
			BETTER_AUTH_URL: 'https://sign.example',
			OIDC_ISSUER: 'https://account.example',
			OIDC_CLIENT_ID: 'sign-panel',
			OIDC_CLIENT_SECRET: 'secret',
		})) {
			vi.stubEnv(key, value)
		}
	})
	afterEach(() => {
		vi.unstubAllEnvs()
		vi.unstubAllGlobals()
	})

	it("doesn't start better-auth, which reads the provider's discovery", async () => {
		// Never answered, as when the request that asked for it is gone.
		const fetcher = vi.fn(() => new Promise<Response>(() => {}))
		vi.stubGlobal('fetch', fetcher)

		const database = getDatabase()
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(fetcher).not.toHaveBeenCalled()

		getAuth()
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalled())
		expect(getDatabase()).toBe(database)
	})
})
