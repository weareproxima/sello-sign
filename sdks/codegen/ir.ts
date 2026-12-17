// The SDKs' view of Sello Sign's contract: the operations an API key can call
// and the types they use, in a shape every emitter reads the same way.
// Nothing here knows a language; names stay as the contract writes them
// (snake_case members, PascalCase schemas, `resource.method`).
import { YAML } from 'bun'

export const CONTRACT = new URL('../../contracts/openapi.yaml', import.meta.url)
	.pathname

export type TypeRef =
	| { kind: 'string'; format?: string }
	| { kind: 'integer'; format?: string }
	| { kind: 'number' }
	| { kind: 'boolean' }
	| { kind: 'ref'; name: string }
	| { kind: 'array'; items: TypeRef }
	| { kind: 'map'; values: TypeRef }
	| { kind: 'json' }
	| { kind: 'nullable'; of: TypeRef }

export interface Field {
	/** The JSON member's name. */
	name: string
	type: TypeRef
	required: boolean
	description?: string
}

export interface ObjectType {
	kind: 'object'
	name: string
	description?: string
	fields: Field[]
}

export interface EnumType {
	kind: 'enum'
	name: string
	description?: string
	values: string[]
	/** An extensible enum: a client takes a value it doesn't know as valid. */
	extensible: boolean
	/** Each value's name in code, from x-enum-varnames, where the contract gives them. */
	names?: string[]
}

export type NamedType = ObjectType | EnumType

export interface Param {
	/** The argument's name: the query's or the path's member, or the header's argument. */
	name: string
	type: TypeRef
	required: boolean
	description?: string
	/** For an array in the query: `form` without explode, comma-separated. */
	commaSeparated?: boolean
}

/** A header the operation takes as an argument: `X-Organization-Id` is `organization`. */
export interface HeaderParam extends Param {
	header: string
}

export type Response = { kind: 'json'; type: TypeRef } | { kind: 'none' }

export interface Operation {
	operationId: string
	resource: string
	method: string
	http: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
	path: string
	summary: string
	description?: string
	/** The path's members the caller passes, in the path's order: not the workspace. */
	pathParams: Param[]
	/**
	 * The path names the workspace (`{workspace_id}`): the client's, `self`
	 * —the key's— unless it's set up with another.
	 */
	workspace: boolean
	/** The headers it takes as arguments, before the path's. */
	headers: HeaderParam[]
	query: Param[]
	body?: { type: TypeRef; required: boolean }
	/** The body is a document as it is: JSON (El Salvador, Honduras) or XML. */
	document?: boolean
	response: Response
	/** A cursor page: its items' type. */
	page?: { type: string; items: TypeRef }
	/** Sending it again can't make a second thing: retried after a 5xx or a lost connection. */
	retrySafe: boolean
}

export interface Problem {
	/** The slug in PascalCase: `OrganizationNotFound`. */
	name: string
	/** The slug: `organization-not-found`. */
	type: string
	description?: string
}

export interface Resource {
	/** As the contract's x-scalar-method writes it: `apiKeys`. */
	name: string
	description?: string
	operations: Operation[]
}

export interface Surface {
	title: string
	version: string
	baseURL: string
	resources: Resource[]
	types: NamedType[]
	problems: Problem[]
}

// What the contract doesn't say and the SDKs decide.
const SAFE_POSTS = new Set([
	// Nothing is kept: it only verifies.
	'verifications.verify',
	// Idempotent by workspace, country and tax id: the same one answers 200.
	'organizations.create',
])
// The schemes an API key is.
const KEY_SCHEME = 'apiKey'
// The operations a key calls that the SDKs leave out: MCP is for agents.
const LEFT_OUT_TAGS = new Set(['MCP'])
// The path's member every operation of a workspace has: the client's.
const WORKSPACE = 'workspace_id'
// The argument each header the SDKs take is.
const HEADER_ARGS: Record<string, string> = {
	'X-Organization-Id': 'organization',
}
// The names of the bodies and answers the contract writes inline.
const BODIES: Record<string, string> = {
	'verifications.verify': 'VerificationInput',
	'organizations.update': 'OrganizationUpdate',
	'certificates.upload': 'CertificateInput',
	'certificates.update': 'CertificateUpdate',
	'delegations.create': 'DelegationInput',
	'apiKeys.create': 'ApiKeyInput',
}
const ANSWERS: Record<string, string> = {
	'apiKeys.create': 'ApiKeyWithSecret',
}

export async function load(path = CONTRACT): Promise<Surface> {
	const doc: any = YAML.parse(await Bun.file(path).text())
	const schemas: Record<string, any> = doc.components.schemas
	const deref = (v: any) => {
		while (v?.$ref)
			v = v.$ref
				.split('/')
				.slice(1)
				.reduce((o: any, k: string) => o[k], doc)
		return v
	}
	const types = new Map<string, NamedType>()

	const refName = (ref: string) => ref.split('/').pop()!
	const clean = (s?: string) => s?.trim() || undefined
	const isNull = (v: any) => v?.type === 'null'
	// A summary as a sentence: «Firmar un documento.»
	const sentence = (s: string) => (/[.!?:]$/.test(s) ? s : s + '.')

	// A schema that is only another (`Certificate`) names that one.
	const alias = (s: any) => !!s?.$ref && Object.keys(s).length === 1
	const aliases = new Map<string, string>()
	for (const [n, s] of Object.entries<any>(schemas))
		if (alias(s)) aliases.set(refName(s.$ref), n)

	const named = (schema: string): TypeRef => {
		if (schema === 'Problem') return { kind: 'ref', name: 'ProblemDetails' }
		const s = schemas[schema]
		if (!s) throw new Error(`no schema ${schema}`)
		if (alias(s)) return named(refName(s.$ref))
		const name = aliases.get(schema) ?? schema
		if (types.has(name)) return { kind: 'ref', name }
		if (s.type === 'string' && (s.enum || s['x-extensible-enum'])) {
			types.set(name, enumOf(name, s))
			return { kind: 'ref', name }
		}
		if (s.type === 'object' || s.allOf) {
			register(name, s)
			return { kind: 'ref', name }
		}
		// A schema that only names a scalar (a pattern, a nullable cursor) or
		// another schema: that one.
		return typeOf(s, name, '')
	}

	const register = (name: string, s: any) => {
		const placeholder: ObjectType = { kind: 'object', name, fields: [] }
		types.set(name, placeholder)
		Object.assign(placeholder, objectOf(name, s))
	}

	const enumOf = (name: string, s: any): EnumType => {
		const values = (s.enum ?? s['x-extensible-enum']).filter(
			(v: any) => v !== null
		)
		const names: string[] | undefined = s['x-enum-varnames']
		if (names && names.length !== values.length)
			throw new Error(`${name}: x-enum-varnames doesn't name every value`)
		return {
			kind: 'enum',
			name,
			values,
			extensible: !s.enum,
			description: clean(s.description),
			...(names ? { names } : {}),
		}
	}

	const objectOf = (
		name: string,
		s: any
	): Omit<ObjectType, 'kind' | 'name'> => {
		const parts = s.allOf
			? s.allOf.map((p: any) => (p.$ref ? deref(p) : p))
			: [s]
		const fields: Field[] = []
		for (const part of parts) {
			for (const [k, v] of Object.entries<any>(part.properties ?? {})) {
				const required = (part.required ?? []).includes(k)
				const before = fields.find((f) => f.name === k)
				// A later part that says a member again says it better: Workspace's
				// role, null with a key, over WorkspaceSummary's.
				if (before) {
					if (v.oneOf || v.anyOf || v.type || v.$ref) {
						before.type = typeOf(v, name, k)
						before.description = clean(v.description) ?? before.description
					}
					before.required ||= required
					continue
				}
				fields.push({
					name: k,
					type: typeOf(v, name, k),
					required,
					description: clean(v.description),
				})
			}
		}
		return { fields, description: clean(s.description) }
	}

	const pascal = (s: string) =>
		s.replace(/(^|_|-|\.)([a-z0-9])/g, (_, __, c) => c.toUpperCase())

	// The type of a schema found at owner.member.
	const typeOf = (v: any, owner: string, member: string): TypeRef => {
		if (v.$ref) return named(refName(v.$ref))
		if (v.allOf) {
			if (v.allOf.length === 1 && v.allOf[0].$ref)
				return named(refName(v.allOf[0].$ref))
			throw new Error(
				`${owner}.${member}: an allOf of several parts inside a member`
			)
		}
		if (v.anyOf || v.oneOf) {
			const branches = (v.anyOf ?? v.oneOf) as any[]
			const others = branches.filter((b) => !isNull(b))
			if (others.length === 1 && others.length < branches.length)
				return { kind: 'nullable', of: typeOf(others[0], owner, member) }
			throw new Error(`${owner}.${member}: anyOf/oneOf the SDKs don't type`)
		}
		const t = v.type
		if (Array.isArray(t)) {
			const others = t.filter((x: string) => x !== 'null')
			if (others.length !== 1 || !t.includes('null'))
				throw new Error(`${owner}.${member}: type ${t}`)
			return {
				kind: 'nullable',
				of: typeOf(
					{
						...v,
						type: others[0],
						enum: v.enum?.filter((e: any) => e !== null),
					},
					owner,
					member
				),
			}
		}
		switch (t) {
			// Always null: a list that isn't paged has no next cursor.
			case 'null':
				return { kind: 'nullable', of: { kind: 'string' } }
			case 'string':
				if (v.enum || v['x-extensible-enum']) {
					const name = owner + pascal(member)
					if (!types.has(name)) types.set(name, enumOf(name, v))
					return { kind: 'ref', name }
				}
				return { kind: 'string', ...(v.format ? { format: v.format } : {}) }
			case 'integer':
				return { kind: 'integer', ...(v.format ? { format: v.format } : {}) }
			case 'number':
				return { kind: 'number' }
			case 'boolean':
				return { kind: 'boolean' }
			case 'array':
				// An inline item is named for one of them: Usage.items, UsageItem.
				return {
					kind: 'array',
					items: typeOf(v.items, owner, member.replace(/s$/, '')),
				}
			case 'object':
			case undefined: {
				if (v.properties) {
					const name = owner + pascal(member)
					if (!types.has(name)) register(name, v)
					return { kind: 'ref', name }
				}
				if (
					v.additionalProperties &&
					typeof v.additionalProperties === 'object'
				)
					return {
						kind: 'map',
						values: typeOf(v.additionalProperties, owner, member),
					}
				return { kind: 'json' }
			}
		}
		throw new Error(`${owner}.${member}: type ${t}`)
	}

	// A body or an answer: a schema of its own, or one written inline, which
	// gets the name given.
	const inline = (schema: any, name: string | undefined, what: string) => {
		if (schema.$ref) return named(refName(schema.$ref))
		if (!name) throw new Error(`${what}: inline, without a name in ir.ts`)
		if (!types.has(name)) register(name, schema)
		return { kind: 'ref', name } as TypeRef
	}

	// The operations an API key can call.
	const resources = new Map<string, Resource>()
	const tags = new Map<string, string>(
		(doc.tags ?? []).map((t: any) => [t.name, clean(t.description)])
	)
	for (const [path, item] of Object.entries<any>(doc.paths)) {
		for (const http of ['get', 'post', 'put', 'patch', 'delete'] as const) {
			const op = item[http]
			if (!op || op.tags?.some((t: string) => LEFT_OUT_TAGS.has(t))) continue
			const security: any[] = op.security ?? doc.security
			if (!security.some((s) => KEY_SCHEME in s)) continue
			const sdkMethod: string = op['x-scalar-method']
			if (!sdkMethod?.includes('.'))
				throw new Error(`${op.operationId}: no x-scalar-method`)
			const [resource, method] = sdkMethod.split('.')
			const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map(
				deref
			)
			const param = (p: any, name = p.name): Param => ({
				name,
				type: typeOf(p.schema, pascal(resource) + pascal(method), p.name),
				required: !!p.required,
				description: clean(p.description),
				...(p.schema?.type === 'array' && p.explode === false
					? { commaSeparated: true }
					: {}),
			})
			const order = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1])
			const pathParams = order
				.filter((n) => n !== WORKSPACE)
				.map((n) => param(params.find((p) => p.in === 'path' && p.name === n)))
			const query = params.filter((p) => p.in === 'query').map((p) => param(p))
			const headers = params
				.filter((p) => p.in === 'header')
				.map((p): HeaderParam => {
					const arg = HEADER_ARGS[p.name]
					if (!arg) throw new Error(`${sdkMethod}: header ${p.name} unnamed`)
					return { ...param(p, arg), header: p.name }
				})

			let body: Operation['body']
			let document = false
			if (op.requestBody) {
				const content = op.requestBody.content
				const kinds = Object.keys(content).sort().join(' ')
				if (kinds === 'application/json application/xml') document = true
				else if (kinds !== 'application/json')
					throw new Error(`${sdkMethod}: a body of ${kinds}`)
				else
					body = {
						type: inline(
							content['application/json'].schema,
							BODIES[sdkMethod],
							`${sdkMethod}'s body`
						),
						required: !!op.requestBody.required,
					}
			}

			const success = Object.entries<any>(op.responses)
				.filter(([c]) => c.startsWith('2'))
				.map(([, r]) => deref(r))
			const json = success
				.flatMap((r) => Object.entries<any>(r.content ?? {}))
				.find(([k]) => k.startsWith('application/json'))
			const paged = query.some((q) => q.name === 'cursor')
			let response: Response = { kind: 'none' }
			if (json) {
				const schema = json[1].schema
				const items = schema.properties?.items?.items
				const listName = items?.$ref
					? refName(items.$ref) + (paged ? 'Page' : 'List')
					: undefined
				response = {
					kind: 'json',
					type: inline(
						schema,
						ANSWERS[sdkMethod] ?? listName,
						`${sdkMethod}'s answer`
					),
				}
			}

			let page: Operation['page']
			if (paged && response.kind === 'json') {
				const t =
					response.type.kind === 'ref' ? types.get(response.type.name) : null
				const items =
					t?.kind === 'object'
						? t.fields.find((f) => f.name === 'items')
						: undefined
				if (!t || !items || items.type.kind !== 'array')
					throw new Error(`${sdkMethod}: a page without items`)
				page = { type: t.name, items: items.type.items }
			}

			const o: Operation = {
				operationId: op.operationId,
				resource,
				method,
				http: http.toUpperCase() as Operation['http'],
				path,
				summary: sentence(clean(op.summary) ?? sdkMethod),
				description: clean(op.description),
				pathParams,
				workspace: order.includes(WORKSPACE),
				headers,
				query,
				body,
				...(document ? { document } : {}),
				response,
				page,
				retrySafe: http !== 'post' || SAFE_POSTS.has(sdkMethod),
			}
			const r = resources.get(resource) ?? {
				name: resource,
				description: tags.get(op.tags?.[0]),
				operations: [],
			}
			r.operations.push(o)
			resources.set(resource, r)
		}
	}

	// RFC 9457's members, with the type as a plain string, and the slugs it
	// takes, as constants.
	const base = schemas.Problem
	const problemDetails: ObjectType = {
		kind: 'object',
		name: 'ProblemDetails',
		description:
			'An error as Sello Sign answers it (RFC 9457): its type, title, status and detail and, for a limit, its members.',
		fields: Object.entries<any>(base.properties).map(([k, v]) => ({
			name: k,
			type: k === 'type' ? { kind: 'string' } : typeOf(v, 'ProblemDetails', k),
			required: (base.required ?? []).includes(k),
			description: k === 'type' ? undefined : clean(v.description),
		})),
	}
	types.set('ProblemDetails', problemDetails)
	const slugs: string[] = base.properties.type['x-extensible-enum'] ?? []
	if (!slugs.length) throw new Error('Problem.type: no x-extensible-enum')
	const problems: Problem[] = slugs.map((type) => ({
		name: pascal(type),
		type,
	}))

	return {
		title: doc.info.title,
		version: doc.info.version,
		baseURL: doc.servers[0].url,
		resources: [...resources.values()],
		types: [...types.values()].sort((a, b) => a.name.localeCompare(b.name)),
		problems: problems.sort((a, b) => a.name.localeCompare(b.name)),
	}
}

if (import.meta.main) {
	const s = await load()
	console.log(
		JSON.stringify(
			{
				resources: s.resources.map(
					(r) =>
						`${r.name}: ${r.operations.map((o) => o.method + (o.page ? '[paged]' : '') + (o.document ? '[document]' : '') + (o.workspace ? '' : '[no workspace]')).join(', ')}`
				),
				types: s.types.map((t) => t.name),
				enums: s.types.filter((t) => t.kind === 'enum').map((t) => t.name),
				problems: s.problems.map((p) => p.type),
			},
			null,
			1
		)
	)
}
