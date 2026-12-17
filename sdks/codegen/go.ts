// The Go SDK's generated part: sdks/go/*.gen.go.
import type {
	Field,
	NamedType,
	Operation,
	Param,
	Surface,
	TypeRef,
} from './ir.ts'
import { HEADER, enumMembers, firstParagraph, goName, wrap } from './names.ts'

const comment = (indent: string, ...parts: (string | undefined)[]) =>
	parts
		.filter(Boolean)
		.map((p) =>
			wrap(p!, 76 - indent.length * 4)
				.map((l) => `${indent}// ${l}`)
				.join('\n')
		)
		.join(`\n${indent}//\n`) + (parts.some(Boolean) ? '\n' : '')

// Go's type of t; optional says the member may be left out.
export function goType(t: TypeRef, optional = false): string {
	switch (t.kind) {
		case 'string':
			if (t.format === 'date-time') return optional ? '*time.Time' : 'time.Time'
			return 'string'
		case 'integer':
			return (optional ? '*' : '') + (t.format === 'int64' ? 'int64' : 'int')
		case 'number':
			return (optional ? '*' : '') + 'float64'
		case 'boolean':
			return (optional ? '*' : '') + 'bool'
		case 'ref':
			return goName(t.name)
		case 'array':
			return `[]${goType(t.items)}`
		case 'map':
			return `map[string]${goType(t.values)}`
		case 'json':
			return 'any'
		case 'nullable':
			return `Nullable[${goType(t.of)}]`
	}
}

function fieldLine(f: Field, types: Map<string, NamedType>): string {
	const t = f.type
	const isObject = t.kind === 'ref' && types.get(t.name)?.kind === 'object'
	let type = goType(t, !f.required)
	if (isObject && !f.required) type = '*' + type
	let tag = f.name
	if (t.kind === 'nullable') tag += ',omitzero'
	else if (!f.required) tag += ',omitempty'
	return (
		comment('\t', firstParagraph(f.description)) +
		`\t${goName(f.name)} ${type} \`json:"${tag}"\`\n`
	)
}

function namedType(t: NamedType, types: Map<string, NamedType>): string {
	const name = goName(t.name)
	if (t.kind === 'enum') {
		const members = enumMembers(t.values, t.names)
		return (
			comment(
				'',
				`${name}: ${firstParagraph(t.description) ?? ''}`,
				t.extensible
					? "An extensible enum: take a value it doesn't list as valid."
					: undefined
			) +
			`type ${name} string\n\nconst (\n${members.map((m) => `\t${name}${goName(m.words)} ${name} = ${JSON.stringify(m.value)}\n`).join('')})\n`
		)
	}
	return (
		comment('', `${name}: ${firstParagraph(t.description) ?? ''}`) +
		`type ${name} struct {\n${t.fields.map((f) => fieldLine(f, types)).join('')}}\n`
	)
}

export const paramsName = (o: Operation) =>
	`${goName(o.resource)}${goName(o.method)}Params`

// A query member's Go type, and how it's set.
function queryField(q: Param): { type: string; set: string } {
	const name = goName(q.name)
	const t = q.type
	if (t.kind === 'array')
		return {
			type: goType(t),
			set: `setStrings(q, "${q.name}", params.${name}, ${!!q.commaSeparated})`,
		}
	if (t.kind === 'boolean')
		return { type: '*bool', set: `setBool(q, "${q.name}", params.${name})` }
	if (t.kind === 'integer')
		return { type: 'int', set: `setInt(q, "${q.name}", params.${name})` }
	if (t.kind === 'string' && t.format === 'date-time')
		return {
			type: '*time.Time',
			set: `setTime(q, "${q.name}", params.${name})`,
		}
	return { type: goType(t), set: `setString(q, "${q.name}", params.${name})` }
}

function params(o: Operation): string {
	if (!o.query.length) return ''
	return (
		comment(
			'',
			`${paramsName(o)} is the query of ${goName(o.resource)}.${goName(o.method)}.`
		) +
		`type ${paramsName(o)} struct {\n${o.query.map((q) => comment('\t', firstParagraph(q.description)) + `\t${goName(q.name)} ${queryField(q).type}\n`).join('')}}\n`
	)
}

function types(s: Surface): string {
	const byName = new Map(s.types.map((t) => [t.name, t]))
	const problems =
		'// The problem types Sello Sign answers with, to compare with Error.Problem.Type (IsProblem).\nconst (\n' +
		s.problems
			.map(
				(p) =>
					comment('\t', firstParagraph(p.description)) +
					`\tProblem${goName(p.type)} = ${JSON.stringify(p.type)}\n`
			)
			.join('') +
		')\n'
	const ops = s.resources.flatMap((r) => r.operations)
	return [
		`// ${HEADER}\n\npackage sign\n\nimport "time"\n\nvar _ = time.Time{}\n`,
		...s.types.map((t) => namedType(t, byName)),
		...ops.map(params).filter(Boolean),
		problems,
	].join('\n')
}

// The path as an expression: the workspace stays {workspace_id}, which the
// client fills with its own.
const pathExpr = (o: Operation) => {
	if (!o.pathParams.length) return JSON.stringify(o.path)
	const parts = o.path.split(/\{(\w+)\}/)
	const out: string[] = []
	let literal = ''
	parts.forEach((p, i) => {
		if (i % 2 === 0 || p === 'workspace_id') literal += i % 2 ? `{${p}}` : p
		else {
			if (literal) out.push(JSON.stringify(literal))
			literal = ''
			out.push(`url.PathEscape(${goArg(p)})`)
		}
	})
	if (literal) out.push(JSON.stringify(literal))
	return out.join(' + ')
}
const goArg = (n: string) => {
	const name = goName(n)
	return name.charAt(0).toLowerCase() + name.slice(1)
}

function method(o: Operation): string {
	const name = goName(o.method)
	const service = `${goName(o.resource)}Service`
	const args = [
		'ctx context.Context',
		...o.headers.map((h) => `${goArg(h.name)} string`),
		...o.pathParams.map((p) => `${goArg(p.name)} string`),
	]
	if (o.document) args.push('document any')
	if (o.body) args.push(`body ${goType(o.body.type)}`)
	if (o.query.length) args.push(`params *${paramsName(o)}`)
	args.push('opts ...Option')

	const fields = [`method: "${o.http}"`, `path: ${pathExpr(o)}`]
	if (o.headers.length)
		fields.push(
			`headers: map[string]string{${o.headers.map((h) => `${JSON.stringify(h.header)}: ${goArg(h.name)}`).join(', ')}}`
		)
	if (o.query.length) fields.push('query: q')
	if (o.document) fields.push('document: document')
	if (o.body) fields.push('body: &body')
	fields.push(`retrySafe: ${o.retrySafe}`)
	const query = o.query.length
		? `\tq := url.Values{}\n\tif params != nil {\n${o.query.map((q) => `\t\t${queryField(q).set}\n`).join('')}\t}\n`
		: ''
	const sp = `spec{${fields.join(', ')}}`

	let ret: string
	let body: string
	if (o.page) {
		const item = goType(o.page.items)
		ret = `(*Page[${item}], error)`
		body = `\tout := new(Page[${item}])\n\tif err := s.c.do(ctx, ${sp}, out, opts); err != nil {\n\t\treturn nil, err\n\t}\n\treturn out, nil\n`
	} else if (o.response.kind === 'json') {
		const t = goType(o.response.type)
		ret = `(*${t}, error)`
		body = `\tout := new(${t})\n\tif err := s.c.do(ctx, ${sp}, out, opts); err != nil {\n\t\treturn nil, err\n\t}\n\treturn out, nil\n`
	} else {
		ret = 'error'
		body = `\treturn s.c.do(ctx, ${sp}, nil, opts)\n`
	}
	const document = o.document
		? "The document is a string or a []byte, sent as it is —XML if it starts with <, JSON if not—, a json.RawMessage, or any other value, encoded with encoding/json (a map's members in its order, not the document's: pass a struct or the raw JSON to keep it)."
		: undefined
	let out =
		comment(
			'',
			`${name}: ${o.summary}`,
			firstParagraph(o.description),
			document
		) +
		`func (s *${service}) ${name}(${args.join(', ')}) ${ret} {\n${query}${body}}\n`
	if (o.page) {
		const item = goType(o.page.items)
		out +=
			'\n' +
			comment(
				'',
				`${name}AutoPaging goes through every ${item} of every page of ${name}, asking for each page as it's needed.`
			) +
			`func (s *${service}) ${name}AutoPaging(${args.join(', ')}) iter.Seq2[${item}, error] {\n\treturn autoPage(func(cursor string) (*Page[${item}], error) {\n\t\tp := ${paramsName(o)}{}\n\t\tif params != nil {\n\t\t\tp = *params\n\t\t}\n\t\tif cursor != "" {\n\t\t\tp.Cursor = cursor\n\t\t}\n\t\treturn s.${name}(${['ctx', ...o.headers.map((h) => goArg(h.name)), ...o.pathParams.map((p) => goArg(p.name))].join(', ')}${o.body ? ', body' : ''}, &p, opts...)\n\t})\n}\n`
	}
	return out
}

function resources(s: Surface): string {
	let out = `// ${HEADER}\n\npackage sign\n\nimport (\n\t"context"\n\t"iter"\n\t"net/url"\n)\n\nvar (\n\t_ = iter.Seq2[int, error](nil)\n\t_ = url.PathEscape\n)\n`
	for (const r of s.resources) {
		const service = `${goName(r.name)}Service`
		out += `\n${comment('', `${service}: ${firstParagraph(r.description) ?? `Sello Sign's ${r.name}.`}`)}type ${service} struct{ c *Client }\n`
		for (const o of r.operations) out += '\n' + method(o)
	}
	out += `\n// Sello Sign's resources, as the client has them.\ntype resources struct {\n${s.resources.map((r) => `\t${goName(r.name)} *${goName(r.name)}Service\n`).join('')}}\n\nfunc (r *resources) init(c *Client) {\n${s.resources.map((r) => `\tr.${goName(r.name)} = &${goName(r.name)}Service{c}\n`).join('')}}\n`
	return out
}

export function emit(s: Surface): Record<string, string> {
	return {
		'go/types.gen.go': types(s),
		'go/resources.gen.go': resources(s),
	}
}
