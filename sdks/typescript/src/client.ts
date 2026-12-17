import { Core, type ClientOptions } from './core.js'
import type { Environment } from './generated/types.js'
import { Resources } from './generated/resources.js'

/**
 * The client of Sello Sign's API (`api.sign.sello.tax`, or your own
 * installation's), with an API key of one workspace and one environment.
 *
 * ```ts
 * const sign = new SelloSign({ apiKey: process.env.SELLO_SIGN_API_KEY })
 * const { signature } = await sign.signatures.sign('06140101011011', dte)
 * ```
 */
export class SelloSign extends Resources {
	/** The key's environment, by its prefix: `test` or `prod`. */
	readonly environment?: Environment
	/** The workspace the client reads: `self`, the key's, unless it was given another. */
	readonly workspace: string

	constructor(options: ClientOptions = {}) {
		const core = new Core(options)
		super(core)
		this.environment = core.environment
		this.workspace = core.workspace
	}
}
