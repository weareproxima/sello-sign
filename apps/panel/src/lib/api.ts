/**
 * The API client: the contract of contracts/README.md, typed.
 *
 * Every call carries the panel's token (`Authorization: Bearer <JWT>`), which
 * better-auth signs with EdDSA for the API (`/api/auth/token`, 15 minutes).
 * It goes to `/api/sign/*`, which the panel's server forwards to `API_URL`
 * unchanged (`routes/api/sign/$.ts`).
 */

import { limitMessage } from './limits'

export type Environment = 'test' | 'prod'
export type Role = 'owner' | 'admin' | 'member'

export type Me = {
	user: { id: string; email: string; name: string }
	workspaces: WorkspaceSummary[]
}

export type WorkspaceSummary = {
	id: string
	name: string
	role: Role
	plan: string | null
	default_country: string | null
}

export type Limits = {
	organizations: number | null
	prod_signatures: number | null
	test_signatures: number | null
	members: number | null
	requests_per_minute: number | null
	retention_days: number | null
	prod_hard_cap: number | null
	test_hard_cap: number | null
}

export type Workspace = Omit<WorkspaceSummary, 'role'> & {
	role: Role | null
	sello_workspace_id: string | null
	closed: boolean
	limits: Limits
	/** The signatures a minute the space set for itself, below
	 * `limits.requests_per_minute`; `null` is the plan's. */
	requests_per_minute: number | null
	created_at: string
}

export type SelloOrganizationStatus =
	'open' | 'available' | 'ask' | 'full' | 'closed'

export type SelloOrganization = {
	id: string
	name: string
	country: string
	role: Role
	status: SelloOrganizationStatus
	/** The space here, when it has one (`open`). */
	workspace_id: string | null
	max_members: number | null
}

export type Member = {
	user_id: string
	email: string | null
	name: string | null
	role: Role
}

/** Who sent an invitation. */
export type InvitedBy = {
	user_id: string
	email: string | null
	name: string | null
}

export type Invitation = {
	id: string
	email: string
	role: Role
	status: 'pending' | 'expired'
	invited_by: InvitedBy
	expires_at: string
	created_at: string
}

/** With its token, only when it's created. */
export type CreatedInvitation = Invitation & { token: string }

/** What an invitation says to whoever holds its link. */
export type InvitationLookup = {
	workspace_id: string
	workspace_name: string
	email: string
	role: Role
	status: 'pending' | 'expired' | 'accepted'
	invited_by: InvitedBy
	expires_at: string
}

export type UsageEntry = {
	month: string
	environment: Environment
	signatures: number
}

export type Usage = { plan: string | null; limits: Limits; items: UsageEntry[] }

export type Certificate = {
	id: string
	environment: Environment
	tax_id: string | null
	subject: string
	issuer: string
	serial: string
	not_before: string | null
	not_after: string | null
	active: boolean
	created_at: string
}

export type Relation = 'owned' | 'delegated'

export type Organization = {
	id: string
	name: string
	tax_id: string
	country: string
	relation: Relation
	sello_workspace_id: string | null
	contact_email: string | null
	/** For a delegated one: what the delegation lets this space do. */
	delegation: { id: string; scopes: DelegationScope[]; locked: boolean } | null
	certificates: { test: Certificate | null; prod: Certificate | null }
	created_at: string
}

export const DELEGATION_SCOPES = [
	'sign',
	'certificates:read',
	'certificates:write',
] as const
export type DelegationScope = (typeof DELEGATION_SCOPES)[number]

export type Delegation = {
	id: string
	workspace_id: string
	workspace_name: string
	scopes: DelegationScope[]
	locked: boolean
	created_at: string
}

export const API_KEY_SCOPES = [
	'sign',
	'organizations:read',
	'organizations:write',
	'certificates:read',
	'certificates:write',
	'delegations:read',
	'delegations:write',
	'keys:read',
	'keys:write',
	'logs:read',
] as const
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number]

export type ApiKey = {
	id: string
	name: string
	environment: Environment
	scopes: ApiKeyScope[]
	organization_id: string | null
	prefix: string
	/** The key's own signatures a minute, on top of the space's; `null` is
	 * none. */
	requests_per_minute: number | null
	last_used_at: string | null
	created_at: string
}

export type CreatedApiKey = ApiKey & { key: string }

export type SignatureStatus = 'signed' | 'failed'

/** An entry of the log: a signature, or an attempt that failed. */
export type SignatureEntry = {
	id: string
	organization_id: string
	/** `null` once the organization is deleted. */
	organization_name: string | null
	environment: Environment
	status: SignatureStatus
	/** What the API answered when it wasn't signed; `null` if it was. */
	error: { type: string; detail: string } | null
	/** Empty if the document says none, or couldn't be read. */
	document_id: string
	document_type: string
	api_key_id: string | null
	/** Who signed from the panel; `null` for an API key. */
	user_id: string | null
	signed_by_workspace_id: string
	duration_ms: number
	created_at: string
}

/** What an event of the audit log is about (contracts/openapi.yaml). */
export const AUDIT_TARGET_TYPES = [
	'workspace',
	'member',
	'invitation',
	'organization',
	'certificate',
	'delegation',
	'api_key',
] as const
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number]

/** Who acted: a person, a key, Sello's billing, the server's console,
 * another space or the API itself. */
export type AuditActorType =
	'user' | 'api_key' | 'billing' | 'console' | 'workspace' | 'system'

/** An event of the space's audit log, «Actividad». `action` is
 * `<target>.<verb>` (`lib/audit.ts` words each one). */
export type AuditEvent = {
	id: string
	action: string
	actor: {
		type: AuditActorType
		/** The person's `user_id`, the key's id or the space's id. */
		id: string | null
		email: string | null
		name: string | null
		/** `mcp`: a key, through the MCP server. */
		via: 'mcp' | null
	}
	target: { type: AuditTargetType; id: string | null; label: string }
	details: Record<string, unknown>
	created_at: string
}

export type AuditFilters = {
	action?: string
	target_type?: AuditTargetType
	target_id?: string
	actor_type?: AuditActorType
	actor_id?: string
	from?: string
	to?: string
	limit?: number
	cursor?: string
}

export type Page<T> = { items: T[]; next_cursor: string | null }

/** The most items the API answers in a page (`?limit=`). */
const MAX_PAGE = 100

/** `POST /verifications`: the document comes back as text. */
export type VerificationResult = {
	valid: boolean
	document: string | null
	document_id: string
	document_type: string
}

/** What deleting the account would do to one of the person's spaces. */
export type AccountOutcome = 'leave' | 'delete' | 'transfer' | 'delegated'

export type AccountDeletion = {
	/** Whether `DELETE /me` would delete it now. */
	allowed: boolean
	workspaces: {
		id: string
		name: string
		role: Role
		members: number
		organizations: number
		outcome: AccountOutcome
	}[]
}

export type SignResult = {
	signature: string
	document_id: string | null
	document_type: string | null
}

/** A problem+json answer (RFC 9457). */
export type Problem = {
	type: string
	title: string
	status: number
	detail?: string
	/** In the plan's limits: the one reached. */
	limit?: number
	/** In `rate-limited`: whose limit it is. */
	applies_to?: 'api_key' | 'workspace'
	/** In `monthly-limit-reached`: the environment. */
	environment?: Environment
	/** In `monthly-limit-reached`: when it counts again (UTC). */
	resets_at?: string
}

export class ApiError extends Error {
	readonly status: number
	readonly problem: Problem | null
	/** `Retry-After`, in seconds, when the API sent it (the limits). */
	readonly retryAfter: number | null

	constructor(
		status: number,
		problem: Problem | null,
		retryAfter: number | null = null
	) {
		super(problem?.detail || problem?.title || `HTTP ${status}`)
		this.name = 'ApiError'
		this.status = status
		this.problem = problem
		this.retryAfter = retryAfter
	}

	/** The stable slug of the problem (`organization-not-found`…). */
	get type(): string | null {
		return this.problem?.type ?? null
	}
}

/** What the client needs from its surroundings; replaced in tests. */
export type Transport = {
	/** Where `/workspaces/…` hangs from: the panel's `/api/sign`. */
	base: string
	fetch: typeof fetch
	/** A fresh token for the API. */
	token: () => Promise<string>
}

/** Keeps the token until a minute before it expires. */
export function tokenCache(
	load: () => Promise<string>,
	now: () => number = Date.now
): { get: () => Promise<string>; clear: () => void } {
	let cached: { token: string; expires: number } | null = null
	let pending: Promise<string> | null = null
	return {
		async get() {
			if (cached && cached.expires - 60_000 > now()) return cached.token
			pending ??= load()
				.then((token) => {
					cached = { token, expires: expiryOf(token) ?? now() + 5 * 60_000 }
					return token
				})
				.finally(() => {
					pending = null
				})
			return pending
		},
		clear() {
			cached = null
		},
	}
}

/** `exp` of a JWT, in milliseconds; `null` if it can't be read. */
export function expiryOf(token: string): number | null {
	const part = token.split('.')[1]
	if (!part) return null
	try {
		const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
		const json = JSON.parse(atob(base64)) as { exp?: unknown }
		return typeof json.exp === 'number' ? json.exp * 1000 : null
	} catch {
		return null
	}
}

type RequestOptions = {
	method?: string
	query?: Record<string, string | number | undefined | null>
	body?: unknown
	/** Sent as is, with this content type, instead of JSON. */
	raw?: { body: string; contentType: string }
	headers?: Record<string, string>
	/** The body as a file (an export), instead of JSON. */
	blob?: boolean
}

export function createApi(transport: Transport) {
	async function request<T>(
		path: string,
		options: RequestOptions = {}
	): Promise<T> {
		const url = new URL(`${transport.base}${path}`, 'http://panel.invalid')
		for (const [key, value] of Object.entries(options.query ?? {})) {
			if (value !== undefined && value !== null && value !== '')
				url.searchParams.set(key, String(value))
		}
		const headers: Record<string, string> = {
			accept: 'application/json',
			authorization: `Bearer ${await transport.token()}`,
			...options.headers,
		}
		let body: string | undefined
		if (options.raw) {
			body = options.raw.body
			headers['content-type'] = options.raw.contentType
		} else if (options.body !== undefined) {
			body = JSON.stringify(options.body)
			headers['content-type'] = 'application/json'
		}
		const target = transport.base.startsWith('http')
			? url.toString()
			: `${url.pathname}${url.search}`
		const response = await transport.fetch(target, {
			method: options.method ?? 'GET',
			headers,
			body,
		})
		if (!response.ok) {
			let problem: Problem | null = null
			try {
				const parsed = (await response.json()) as Partial<Problem>
				if (parsed && typeof parsed === 'object' && 'type' in parsed)
					problem = problemOf(parsed, response.status)
			} catch {
				problem = null
			}
			throw new ApiError(
				response.status,
				problem,
				retryAfterOf(response.headers.get('retry-after'))
			)
		}
		if (response.status === 204) return undefined as T
		if (options.blob) return (await response.blob()) as T
		const text = await response.text()
		return (text ? JSON.parse(text) : undefined) as T
	}

	/** The whole of a list, page after page. The pages of this panel search,
	 * count and offer what it answers, so a list cut at its first page would
	 * say that something that exists doesn't. The two that are read a page at a
	 * time (`signatures`, `auditEvents`) answer their `Page`. */
	async function all<T>(
		path: string,
		query: RequestOptions['query'] = {}
	): Promise<T[]> {
		const items: T[] = []
		let cursor: string | null = null
		do {
			const page: Page<T> = await request<Page<T>>(path, {
				query: { ...query, cursor },
			})
			items.push(...page.items)
			cursor = page.next_cursor
		} while (cursor)
		return items
	}

	const w = (workspace: string) =>
		`/workspaces/${encodeURIComponent(workspace)}`
	const o = (workspace: string, organization: string) =>
		`${w(workspace)}/organizations/${encodeURIComponent(organization)}`

	return {
		request,
		me: () => request<Me>('/me'),
		selloOrganizations: () => all<SelloOrganization>('/me/sello-organizations'),
		createWorkspace: (
			body:
				| { name: string; default_country: string }
				| { sello_workspace_id: string }
		) => request<Workspace>('/workspaces', { method: 'POST', body }),
		workspace: (id: string) => request<Workspace>(w(id)),
		updateWorkspace: (
			id: string,
			body: {
				name?: string
				default_country?: string
				/** The space's own signatures a minute; `null` is the plan's. */
				requests_per_minute?: number | null
			}
		) => request<Workspace>(w(id), { method: 'PATCH', body }),
		members: (id: string) => all<Member>(`${w(id)}/members`),
		updateMemberRole: (id: string, userId: string, role: Role) =>
			request<Member>(`${w(id)}/members/${encodeURIComponent(userId)}`, {
				method: 'PATCH',
				body: { role },
			}),
		invitations: (id: string) => all<Invitation>(`${w(id)}/invitations`),
		/** Answers the token once; the panel's server sends it by e-mail
		 * (`server/invitations.ts`). */
		createInvitation: (id: string, body: { email: string; role: Role }) =>
			request<CreatedInvitation>(`${w(id)}/invitations`, {
				method: 'POST',
				body,
			}),
		revokeInvitation: (id: string, invitationId: string) =>
			request<void>(
				`${w(id)}/invitations/${encodeURIComponent(invitationId)}`,
				{ method: 'DELETE' }
			),
		/** A new token and 7 more days, answered once; the panel's server
		 * sends the e-mail again (`server/invitations.ts`). */
		renewInvitation: (id: string, invitationId: string) =>
			request<CreatedInvitation>(
				`${w(id)}/invitations/${encodeURIComponent(invitationId)}/renewals`,
				{ method: 'POST' }
			),
		/** Takes someone out of the space, or, with one's own id, leaves it. */
		removeMember: (id: string, userId: string) =>
			request<void>(`${w(id)}/members/${encodeURIComponent(userId)}`, {
				method: 'DELETE',
			}),
		/** Everything of the space, as the JSON file the API makes. */
		exportWorkspace: (id: string) =>
			request<Blob>(`${w(id)}/export`, { blob: true }),
		/** Deletes the space with everything in it (only an owner);
		 * `confirmation` is its name, as it is. */
		deleteWorkspace: (id: string, confirmation: string) =>
			request<void>(w(id), { method: 'DELETE', body: { confirmation } }),
		/** What deleting the account would do (self-hosted). */
		accountDeletion: () => request<AccountDeletion>('/me/account-deletion'),
		/** Deletes what the API keeps of the person (self-hosted), before the
		 * panel deletes the account (`server/account.ts`). */
		deleteMe: () => request<void>('/me', { method: 'DELETE' }),
		lookupInvitation: (token: string) =>
			request<InvitationLookup>('/invitation-lookups', {
				method: 'POST',
				body: { token },
			}),
		acceptInvitation: (token: string) =>
			request<Workspace>('/invitation-acceptances', {
				method: 'POST',
				body: { token },
			}),
		usage: (id: string) => request<Usage>(`${w(id)}/usage`),

		organizations: (workspace: string, relation?: Relation) =>
			all<Organization>(`${w(workspace)}/organizations`, {
				relation,
				limit: MAX_PAGE,
			}),
		organization: (workspace: string, id: string) =>
			request<Organization>(o(workspace, id)),
		createOrganization: (
			workspace: string,
			body: {
				name: string
				tax_id: string
				country: string
				contact_email?: string
				sello_workspace_id?: string
			}
		) =>
			request<Organization>(`${w(workspace)}/organizations`, {
				method: 'POST',
				body,
			}),
		updateOrganization: (
			workspace: string,
			id: string,
			body: { name?: string; contact_email?: string | null }
		) => request<Organization>(o(workspace, id), { method: 'PATCH', body }),
		deleteOrganization: (workspace: string, id: string) =>
			request<void>(o(workspace, id), { method: 'DELETE' }),

		certificates: (workspace: string, organization: string) =>
			all<Certificate>(`${o(workspace, organization)}/certificates`),
		uploadCertificate: (
			workspace: string,
			organization: string,
			body: {
				environment: Environment
				file: string
				password?: string
				activate?: boolean
			}
		) =>
			request<Certificate>(`${o(workspace, organization)}/certificates`, {
				method: 'POST',
				body,
			}),
		setCertificateActive: (
			workspace: string,
			organization: string,
			id: string,
			active: boolean
		) =>
			request<Certificate>(
				`${o(workspace, organization)}/certificates/${encodeURIComponent(id)}`,
				{ method: 'PATCH', body: { active } }
			),
		deleteCertificate: (workspace: string, organization: string, id: string) =>
			request<void>(
				`${o(workspace, organization)}/certificates/${encodeURIComponent(id)}`,
				{ method: 'DELETE' }
			),

		delegations: (workspace: string, organization: string) =>
			all<Delegation>(`${o(workspace, organization)}/delegations`),
		createDelegation: (
			workspace: string,
			organization: string,
			body: { workspace_id: string; scopes: DelegationScope[] }
		) =>
			request<Delegation>(`${o(workspace, organization)}/delegations`, {
				method: 'POST',
				body,
			}),
		deleteDelegation: (workspace: string, organization: string, id: string) =>
			request<void>(
				`${o(workspace, organization)}/delegations/${encodeURIComponent(id)}`,
				{ method: 'DELETE' }
			),

		/** Signs from the panel: the document as its country's format says. */
		sign: (
			workspace: string,
			organization: string,
			environment: Environment,
			document: string,
			contentType: string
		) =>
			request<SignResult>(`${o(workspace, organization)}/signatures`, {
				method: 'POST',
				query: { environment },
				raw: { body: document, contentType },
			}),

		/** Verifies against the organization's active certificate in an
		 * environment; nothing is kept. */
		verify: (
			organization: string,
			environment: Environment,
			signature: string
		) =>
			request<VerificationResult>('/verifications', {
				method: 'POST',
				headers: { 'x-organization-id': organization },
				body: { signature, environment },
			}),

		claimableOrganizations: (workspace: string) =>
			all<Organization>(`${w(workspace)}/claimable-organizations`),
		claimOrganizations: (workspace: string, organizationIds: string[]) =>
			request<unknown>(`${w(workspace)}/organization-claims`, {
				method: 'POST',
				body: { organization_ids: organizationIds },
			}),

		apiKeys: (workspace: string) =>
			all<ApiKey>(`${w(workspace)}/api-keys`, { limit: MAX_PAGE }),
		createApiKey: (
			workspace: string,
			body: {
				name: string
				environment: Environment
				scopes: ApiKeyScope[]
				organization_id?: string
				/** The key's own signatures a minute. */
				requests_per_minute?: number
			}
		) =>
			request<CreatedApiKey>(`${w(workspace)}/api-keys`, {
				method: 'POST',
				body,
			}),
		revokeApiKey: (workspace: string, id: string) =>
			request<void>(`${w(workspace)}/api-keys/${encodeURIComponent(id)}`, {
				method: 'DELETE',
			}),

		signatures: (
			workspace: string,
			filters: {
				status?: SignatureStatus
				organization_id?: string
				environment?: Environment
				from?: string
				to?: string
				limit?: number
				cursor?: string
			}
		) =>
			request<Page<SignatureEntry>>(`${w(workspace)}/signatures`, {
				query: filters,
			}),
		signature: (workspace: string, id: string) =>
			request<SignatureEntry>(
				`${w(workspace)}/signatures/${encodeURIComponent(id)}`
			),

		/** The space's audit log, newest first (owners and admins). */
		auditEvents: (workspace: string, filters: AuditFilters) =>
			request<Page<AuditEvent>>(`${w(workspace)}/audit-events`, {
				query: filters,
			}),
	}
}

/** A problem+json body, keeping the fields of the plan's limits. */
export function problemOf(parsed: Partial<Problem>, status: number): Problem {
	const problem: Problem = {
		type: String(parsed.type),
		title: String(parsed.title ?? ''),
		status: Number(parsed.status ?? status),
		detail: parsed.detail ? String(parsed.detail) : undefined,
	}
	if (typeof parsed.limit === 'number') problem.limit = parsed.limit
	if (parsed.applies_to === 'api_key' || parsed.applies_to === 'workspace')
		problem.applies_to = parsed.applies_to
	if (parsed.environment === 'test' || parsed.environment === 'prod')
		problem.environment = parsed.environment
	if (typeof parsed.resets_at === 'string') problem.resets_at = parsed.resets_at
	return problem
}

/** `Retry-After` in seconds (the API sends seconds, never a date). */
export function retryAfterOf(value: string | null): number | null {
	if (!value || !/^\d+$/.test(value.trim())) return null
	return Number(value.trim())
}

export type Api = ReturnType<typeof createApi>

/** The browser's token: from better-auth's `/api/auth/token`, with the
 * session cookie. */
const browserToken = tokenCache(async () => {
	const response = await fetch('/api/auth/token', { credentials: 'include' })
	if (!response.ok) throw new ApiError(401, null)
	const { token } = (await response.json()) as { token: string }
	return token
})

export const api = createApi({
	base: '/api/sign',
	fetch: (input, init) => fetch(input, init),
	token: browserToken.get,
})

/** Forget the token (signing out). */
export const clearToken = browserToken.clear

/**
 * The sentence for a failed action, with Sello's molds: «No se pudo
 * {acción}. Vuelva a intentarlo.», or what the problem's type says better.
 */
export function errorMessage(error: unknown, action: string): string {
	if (error instanceof ApiError) {
		const limit = limitMessage(error.problem, error.retryAfter)
		if (limit) return limit
		const known = error.type ? PROBLEMS[error.type] : undefined
		if (known) return known
		if (error.status === 401)
			return 'Su sesión terminó. Vuelva a iniciar sesión.'
		if (error.status === 403) return 'No tiene permiso para hacer esto.'
		if (error.status === 502 || error.status === 503)
			return 'No se pudo contactar con el API. Vuelva a intentarlo en unos minutos.'
		if (error.status === 422 && error.problem?.detail)
			return error.problem.detail
	}
	if (error instanceof TypeError)
		return 'Revise su conexión y vuelva a intentarlo.'
	return `No se pudo ${action}. Vuelva a intentarlo.`
}

/** The problems the panel words itself; the rest use the mold. */
const PROBLEMS: Record<string, string> = {
	'delegation-locked':
		'Esta delegación es de la plataforma de Sello y solo ella puede quitarla.',
	'delegation-exists':
		'Ese espacio ya tiene una delegación de esta organización.',
	'delegation-not-found': 'La delegación ya no existe.',
	'organization-has-delegations':
		'La organización tiene delegaciones. Quítelas antes de borrarla.',
	'organization-not-found':
		'La organización no existe o ya no tiene acceso a ella.',
	'organization-not-claimable':
		'Alguna de esas organizaciones ya no se puede traer. Actualice la lista.',
	'not-organization-owner':
		'Solo el espacio dueño de la organización puede hacer esto.',
	'workspace-not-found': 'El espacio no existe o ya no tiene acceso a él.',
	'workspace-closed': 'Este espacio está cerrado.',
	'workspace-full': 'El plan de esta organización ya no admite más miembros.',
	'members-managed-by-sello':
		'Los miembros de este espacio se invitan y cambian de rol en su cuenta de Sello.',
	'member-not-found': 'Esa persona ya no es miembro del espacio.',
	'account-has-workspaces':
		'Antes de borrar la cuenta, resuelva los espacios que lo impiden.',
	'not-self-hosted':
		'En la nube de Sello Sign, la cuenta se borra escribiendo a Sello.',
	'confirmation-mismatch':
		'El nombre no coincide. Escríbalo tal como aparece en «General».',
	'workspace-has-delegations':
		'Otros espacios usan sus organizaciones por delegación. Quite esas delegaciones antes de borrarlo.',
	'platform-workspace': 'El espacio de la plataforma de Sello no se borra.',
	'workspace-managed-by-sello':
		'Este espacio es el de su organización en Sello y no se borra desde Sello Sign.',
	'organization-ambiguous':
		'Ese NIT nombra más de una organización. Elija la organización por su nombre.',
	'already-member': 'Esa persona ya es miembro del espacio.',
	'last-owner':
		'El espacio se quedaría sin propietario. Haga propietario a otra persona antes.',
	'invitation-not-found': 'La invitación no existe o se revocó.',
	'invitation-exists':
		'Ese correo ya tiene una invitación pendiente. Revóquela antes de enviar otra.',
	'invitation-expired':
		'La invitación venció. Pida otra a quien administra el espacio.',
	'invitation-used': 'Otra cuenta ya aceptó esta invitación.',
	'invitation-email-mismatch':
		'La invitación es para otro correo. Inicie sesión con la cuenta de ese correo.',
	'ask-admin':
		'Solo quien administra la organización puede empezar a usar Sello Sign con ella.',
	'sello-workspace-linked': 'Esa organización de Sello ya está vinculada.',
	'sello-organization-unknown':
		'Sello todavía no termina de crear esta organización. Vuelva a intentarlo en un momento.',
	'sello-organization-closed': 'Esta organización se eliminó en Sello.',
	'billing-unavailable':
		'No se pudo contactar con Sello. Vuelva a intentarlo en unos minutos.',
	'certificate-tax-id-mismatch':
		'La identificación del certificado no es la de la organización.',
	'invalid-certificate':
		'No se pudo leer el certificado. Revise el archivo y su PIN.',
	'certificate-not-active':
		'Esta organización no tiene un certificado activo en ese ambiente.',
	'certificate-expired': 'El certificado venció.',
	'country-not-enabled': 'Este país todavía no se ofrece en esta instalación.',
	'country-not-implemented':
		'Sello Sign todavía no firma documentos de este país.',
	'unsupported-content-type':
		'El tipo de documento no corresponde al país de la organización.',
	'invalid-document': 'El documento no es válido.',
	'payload-too-large': 'El documento es demasiado grande.',
	'api-unavailable':
		'No se pudo contactar con el API. Vuelva a intentarlo en unos minutos.',
}
