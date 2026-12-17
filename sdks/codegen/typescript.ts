// The TypeScript SDK's generated part: sdks/typescript/src/generated.
import type { Field, NamedType, Operation, Surface, TypeRef } from './ir.ts'
import { HEADER, camel, firstParagraph, pascal, wrap } from './names.ts'

const doc = (indent: string, ...parts: (string | undefined)[]): string => {
	const text = parts.filter(Boolean).map((p) => p!.replaceAll('*/', '*\\/'))
	if (!text.length) return ''
	const width = 76 - indent.length * 2
	if (text.length === 1 && text[0].length <= width - 4)
		return `${indent}/** ${text[0]} */\n`
	const paragraphs = text.map((t) =>
		wrap(t, width)
			.map((l) => `${indent} * ${l}`)
			.join('\n')
	)
	return `${indent}/**\n${paragraphs.join(`\n${indent} *\n`)}\n${indent} */\n`
}

export function tsType(t: TypeRef, ns = ''): string {
	switch (t.kind) {
		case 'string':
			return 'string'
		case 'integer':
		case 'number':
			return 'number'
		case 'boolean':
			return 'boolean'
		case 'ref':
			return ns + t.name
		case 'array': {
			const inner = tsType(t.items, ns)
			return /[ |&]/.test(inner) ? `Array<${inner}>` : `${inner}[]`
		}
		case 'map':
			return `Record<string, ${tsType(t.values, ns)}>`
		case 'json':
			return 'Record<string, unknown>'
		case 'nullable':
			return `${tsType(t.of, ns)} | null`
	}
}

const field = (f: Field) =>
	doc('\t', firstParagraph(f.description)) +
	`\t${f.name}${f.required ? '' : '?'}: ${tsType(f.type)}\n`

function namedType(t: NamedType): string {
	if (t.kind === 'enum') {
		const values = t.values.map((v) => `'${v}'`)
		if (t.extensible) values.push('(string & {})')
		return (
			doc('', firstParagraph(t.description)) +
			`export type ${t.name} = ${values.join(' | ')}\n`
		)
	}
	return (
		doc('', firstParagraph(t.description)) +
		`export interface ${t.name} {\n${t.fields.map(field).join('')}}\n`
	)
}

export const paramsName = (o: Operation) =>
	`${pascal(o.resource)}${pascal(o.method)}Params`

function params(o: Operation): string {
	if (!o.query.length) return ''
	return (
		doc('', `The query of \`${o.resource}.${o.method}\`.`) +
		`export interface ${paramsName(o)} {\n${o.query.map((q) => field({ ...q, required: q.required })).join('')}}\n`
	)
}

function types(s: Surface): string {
	const problems =
		doc(
			'',
			'The problem types Sello Sign answers with, to compare with `APIError.type`.'
		) +
		`export const ProblemTypes = {\n${s.problems.map((p) => doc('\t', firstParagraph(p.description)) + `\t${p.name}: '${p.type}',\n`).join('')}} as const\n\n` +
		`export type ProblemType = (typeof ProblemTypes)[keyof typeof ProblemTypes]\n`
	const ops = s.resources.flatMap((r) => r.operations)
	return [
		`// ${HEADER}\n`,
		...s.types.map(namedType),
		...ops.map(params).filter(Boolean),
		problems,
	].join('\n')
}

// The path as a template: the workspace stays `{workspace_id}`, which the
// core fills with the client's.
const pathOf = (o: Operation) =>
	o.pathParams.length
		? '`' +
			o.path.replace(/\{(\w+)\}/g, (m, n) =>
				n === 'workspace_id' ? m : '${p(' + camel(n) + ')}'
			) +
			'`'
		: `'${o.path}'`

function method(o: Operation): string {
	const args: string[] = [
		...o.headers.map((h) => `${camel(h.name)}: string`),
		...o.pathParams.map((p) => `${camel(p.name)}: string`),
	]
	if (o.document) args.push('document: DocumentBody')
	if (o.body)
		args.push(`body: T.${tsType(o.body.type)}${o.body.required ? '' : ' = {}'}`)
	if (o.query.length)
		args.push(
			`params: T.${paramsName(o)}${o.query.some((q) => q.required) ? '' : ' = {}'}`
		)
	args.push('options?: RequestOptions')

	const spec: string[] = [`method: '${o.http}'`, `path: ${pathOf(o)}`]
	if (o.headers.length)
		spec.push(
			`headers: { ${o.headers.map((h) => `'${h.header}': ${camel(h.name)}`).join(', ')} }`
		)
	if (o.query.length)
		spec.push(
			`query: { ${o.query
				.map((q) => {
					const v = `params.${q.name}`
					const key = /^\w+$/.test(q.name) ? q.name : `'${q.name}'`
					return q.type.kind === 'array' && q.commaSeparated
						? `${key}: ${v}?.join(',')`
						: `${key}: ${v}`
				})
				.join(', ')} }`
		)
	if (o.document) spec.push('document')
	if (o.body) spec.push('body')
	spec.push(`retrySafe: ${o.retrySafe}`)
	spec.push(`response: '${o.response.kind}'`)

	let ret: string
	let call = 'request'
	if (o.page) {
		ret = `PagePromise<T.${tsType(o.page.items)}>`
		call = 'page'
	} else if (o.response.kind === 'json')
		ret = `Promise<T.${tsType(o.response.type)}>`
	else ret = 'Promise<void>'

	return (
		doc('\t', o.summary, firstParagraph(o.description)) +
		`\t${camel(o.method)}(${args.join(', ')}): ${ret} {\n\t\treturn this.core.${call}({ ${spec.join(', ')} }, options)\n\t}\n`
	)
}

function resources(s: Surface): string {
	let out = `// ${HEADER}\n
import type { Core, DocumentBody, RequestOptions } from '../core.js'
import type { PagePromise } from '../pagination.js'
import type * as T from './types.js'

const p = encodeURIComponent
`
	for (const r of s.resources)
		out += `\n${doc('', firstParagraph(r.description))}export class ${pascal(r.name)} {\n\tconstructor(private readonly core: Core) {}\n\n${r.operations.map(method).join('\n')}}\n`
	out += `\n/** Sello Sign's resources, as the client has them. */\nexport class Resources {\n${s.resources.map((r) => `\treadonly ${r.name}: ${pascal(r.name)}\n`).join('')}\n\tconstructor(protected readonly core: Core) {\n${s.resources.map((r) => `\t\tthis.${r.name} = new ${pascal(r.name)}(core)\n`).join('')}\t}\n}\n`
	return out
}

export function emit(s: Surface): Record<string, string> {
	return {
		'typescript/src/generated/types.ts': types(s),
		'typescript/src/generated/resources.ts': resources(s),
	}
}
