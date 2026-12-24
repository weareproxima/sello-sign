import { betterAuth } from 'better-auth'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { authOptions } from './auth-options'
import { readConfig } from './config'
import { currentRequest, Database } from './database'
import { deliverEmail } from './email'
import { onWorkers, serverEnv } from './env'

/**
 * The panel's better-auth: accounts, sessions and the EdDSA token the panel
 * sends to the API (`/api/auth/token`, verified there with `/api/auth/jwks`).
 * Server only.
 */
function createAuth() {
	const env = serverEnv()
	const workers = onWorkers()
	// On Workers the defaults (this machine's ports) would be a panel that
	// issues tokens no API accepts: the deployment has to say where it is.
	if (workers && !env.BETTER_AUTH_URL?.trim()) {
		throw new Error('BETTER_AUTH_URL is not set (wrangler.jsonc, vars)')
	}
	const config = readConfig(env)
	const database = getDatabase()
	if (!config.secret && workers)
		throw new Error('BETTER_AUTH_SECRET is not set')
	const options = authOptions({
		config,
		database,
		// Resend with RESEND_API_KEY and EMAIL_FROM; without the key, the
		// server's console (`lib/email.ts`).
		sendEmail: (message) => deliverEmail(message, config.email),
	})
	return betterAuth({
		...options,
		plugins: [...options.plugins, tanstackStartCookies()],
	})
}

type Auth = ReturnType<typeof createAuth>

let instance: Auth | null = null
let database: Database | null = null

/** On Workers, the better-auth of each request that found none started. */
const starting = new WeakMap<object, Auth>()

/**
 * Built on first use, from the environment of that moment (on Workers it
 * exists only inside a request), so a build without the environment still
 * works. One per process or isolate: its database finds each request's pool
 * by itself (`lib/database.ts`).
 *
 * To start, better-auth reads the OIDC provider's discovery document and
 * checks its tables, and every request it serves waits for the same two
 * promises. On Workers they end only if the request that started them does:
 * when its client leaves, or it answers without waiting for them, the runtime
 * cancels its reads, and whoever waits for them waits for good. So there each
 * request starts its own, and the isolate keeps the first one that finished.
 */
export function getAuth(): Auth {
	if (instance) return instance
	if (!onWorkers()) return (instance = createAuth())
	const request = currentRequest()
	let auth = starting.get(request)
	if (!auth) {
		auth = createAuth()
		starting.set(request, auth)
		void keepOnceStarted(auth)
	}
	return auth
}

/**
 * A discovery that failed doesn't fail the start: better-auth goes on without
 * the provider, and nobody could sign in for as long as it was kept.
 */
async function keepOnceStarted(auth: Auth): Promise<void> {
	const { oidc } = readConfig(serverEnv())
	try {
		const { checkSchema, socialProviders } = await auth.$context
		await checkSchema?.()
		if (oidc && !socialProviders.some(({ id }) => id === oidc.providerId)) {
			return
		}
		instance ??= auth
	} catch {
		// better-auth said why in the log, and the request that uses it gets
		// the error. The next one starts another.
	}
}

/**
 * better-auth's database, for the panel's own queries in `auth`
 * (`lib/password-attempts.ts`, `lib/backchannel-logout.ts`). It doesn't build
 * better-auth, whose start is two reads those queries don't need.
 */
export function getDatabase(): Database {
	if (database) return database
	const { databaseUrl } = readConfig(serverEnv())
	if (!databaseUrl) throw new Error('DATABASE_URL is not set')
	return (database = new Database(databaseUrl, { perRequest: onWorkers() }))
}
