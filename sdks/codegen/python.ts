// The Python SDK's generated part: sdks/python/src/sello_sign/types.py and
// _resources.py.
import type {
	Field,
	NamedType,
	Operation,
	Param,
	Surface,
	TypeRef,
} from './ir.ts'
import {
	HEADER,
	enumMembers,
	firstParagraph,
	screaming,
	snake,
	wrap,
} from './names.ts'

const KEYWORDS = new Set([
	'False',
	'None',
	'True',
	'and',
	'as',
	'assert',
	'async',
	'await',
	'break',
	'class',
	'continue',
	'def',
	'del',
	'elif',
	'else',
	'except',
	'finally',
	'for',
	'from',
	'global',
	'if',
	'import',
	'in',
	'is',
	'lambda',
	'nonlocal',
	'not',
	'or',
	'pass',
	'raise',
	'return',
	'try',
	'while',
	'with',
	'yield',
])
const RESERVED_ARGS = new Set([
	'self',
	'options',
	'workspace',
	'timeout',
	'max_retries',
	'extra_headers',
])
// An argument can't be a keyword: `from` is `from_`.
const argName = (n: string) => (KEYWORDS.has(n) ? `${n}_` : n)

const docstring = (
	indent: string,
	...parts: (string | undefined)[]
): string => {
	const text = parts
		.filter(Boolean)
		.map((p) => p!.replaceAll('\\', '\\\\').replaceAll('"""', '\\"\\"\\"'))
	if (!text.length) return ''
	const width = 88 - indent.length
	if (text.length === 1 && text[0].length <= width - 6)
		return `${indent}"""${text[0]}"""\n`
	return `${indent}"""${text
		.map((t) =>
			wrap(t, width)
				.map((l, i) => (i === 0 && t === text[0] ? l : indent + l))
				.join('\n')
		)
		.join(`\n\n`)}\n${indent}"""\n`
}

export function pyType(
	t: TypeRef,
	types: Map<string, NamedType>,
	sequence = false,
	listName = 'list'
): string {
	switch (t.kind) {
		case 'string':
			return 'str'
		case 'integer':
			return 'int'
		case 'number':
			return 'float'
		case 'boolean':
			return 'bool'
		case 'ref': {
			const n = types.get(t.name)
			return n?.kind === 'enum' && n.extensible ? 'str' : t.name
		}
		case 'array':
			return `${sequence ? 'abc.Sequence' : listName}[${pyType(t.items, types, false, listName)}]`
		case 'map':
			return `dict[str, ${pyType(t.values, types, false, listName)}]`
		case 'json':
			return 'dict[str, Any]'
		case 'nullable':
			return `${pyType(t.of, types, sequence, listName)} | None`
	}
}

function namedType(t: NamedType, types: Map<string, NamedType>): string {
	if (t.kind === 'enum') {
		if (!t.extensible)
			return `${t.name} = Literal[${t.values.map((v) => JSON.stringify(v)).join(', ')}]\n${docstring('', firstParagraph(t.description))}`
		return (
			`class ${t.name}(StrEnum):\n` +
			docstring(
				'    ',
				firstParagraph(t.description),
				"An extensible enum: the API's members are plain strings, and may take a value this class doesn't list."
			) +
			enumMembers(t.values, t.names)
				.map((m) => `    ${screaming(m.words)} = ${JSON.stringify(m.value)}\n`)
				.join('')
		)
	}
	for (const f of t.fields)
		if (KEYWORDS.has(f.name))
			throw new Error(`python: ${t.name}.${f.name} is a keyword`)
	const fields = t.fields.map((f) => {
		const type = pyType(f.type, types)
		return (
			`    ${f.name}: ${f.required ? type : `NotRequired[${type}]`}\n` +
			docstring('    ', firstParagraph(f.description))
		)
	})
	return (
		`class ${t.name}(TypedDict):\n` +
		docstring('    ', firstParagraph(t.description)) +
		(fields.join('') || '    pass\n')
	)
}

function types(s: Surface): string {
	const byName = new Map(s.types.map((t) => [t.name, t]))
	const problems =
		`class ProblemType(StrEnum):\n${docstring('    ', 'The problem types Sello Sign answers with, to compare with ``APIError.type``.')}` +
		s.problems
			.map((p) => `    ${screaming(p.name)} = ${JSON.stringify(p.type)}\n`)
			.join('')
	return [
		`# ${HEADER}\n\nfrom __future__ import annotations\n\nfrom enum import StrEnum\nfrom typing import Any, Literal, NotRequired, TypedDict\n\n_ = Any\n`,
		...s.types.map((t) => namedType(t, byName)),
		problems,
	].join('\n\n')
}

function method(
	o: Operation,
	types: Map<string, NamedType>,
	asynchronous: boolean
): string {
	const args = [
		'self',
		...o.headers.map((h) => `${h.name}: str`),
		...o.pathParams.map((p) => `${p.name}: str`),
	]
	if (o.document) args.push('document: DocumentBody')
	const kw: string[] = []
	const members = (fields: (Field | Param)[], sequence: boolean) => {
		const req = fields.filter((f) => f.required)
		const opt = fields.filter((f) => !f.required)
		for (const f of [...req, ...opt]) {
			if (RESERVED_ARGS.has(f.name))
				throw new Error(`python: ${o.resource}.${o.method} argument ${f.name}`)
			const t = pyType(f.type, types, sequence, 'builtins.list')
			const name = argName(f.name)
			kw.push(
				f.required ? `${name}: ${t}` : `${name}: ${t} | NotGiven = NOT_GIVEN`
			)
		}
	}
	const dict = (fields: (Field | Param)[], value = (n: string) => n) =>
		`omit({${fields.map((f) => `"${f.name}": ${value(f.name)}`).join(', ')}})`
	let bodyExpr: string | undefined
	if (o.body) {
		const t =
			o.body.type.kind === 'ref' ? types.get(o.body.type.name) : undefined
		if (t?.kind !== 'object')
			throw new Error(`python: ${o.method}'s body isn't an object`)
		members(t.fields, false)
		bodyExpr = dict(t.fields, argName)
	}
	if (o.query.length) members(o.query, true)
	const signature = [
		...args,
		...(kw.length ? ['*', ...kw] : []),
		'**options: Unpack[RequestOptions]',
	]

	const spec = [
		`"${o.http}"`,
		o.pathParams.length
			? `f"${o.path.replace(/\{(\w+)\}/g, (m, n) => (n === 'workspace_id' ? '{{workspace_id}}' : `{quote(${n})}`))}"`
			: `"${o.path}"`,
	]
	if (o.headers.length)
		spec.push(
			`headers={${o.headers.map((h) => `"${h.header}": ${h.name}`).join(', ')}}`
		)
	if (o.query.length)
		spec.push(
			`query=${dict(o.query, (n) => {
				const q = o.query.find((x) => x.name === n)!
				return q.type.kind === 'array' && q.commaSeparated
					? `comma(${argName(n)})`
					: argName(n)
			})}`
		)
	if (bodyExpr) spec.push(`body=${bodyExpr}`)
	if (o.document) spec.push('document=document')
	spec.push(`retry_safe=${o.retrySafe ? 'True' : 'False'}`)
	spec.push(`response="${o.response.kind}"`)
	const call = `Spec(${spec.join(', ')})`
	const aw = asynchronous ? 'await ' : ''

	let ret: string
	let body: string
	if (o.page) {
		const item = pyType(o.page.items, types)
		ret = `${asynchronous ? 'AsyncPage' : 'SyncPage'}[${item}]`
		body = `return ${aw}self._core.page(${call}, options)`
	} else if (o.response.kind === 'json') {
		ret = pyType(o.response.type, types)
		body = `return cast("${ret}", ${aw}self._core.request(${call}, options))`
	} else {
		ret = 'None'
		body = `${aw}self._core.request(${call}, options)`
	}
	const document = o.document
		? '``document`` is a JSON value —a ``dict``, sent with its members in their order— or its text or bytes, sent as they are: XML if they start with ``<``, JSON if not.'
		: undefined
	return `    ${asynchronous ? 'async ' : ''}def ${snake(o.method)}(\n${signature.map((a) => `        ${a},\n`).join('')}    ) -> ${ret}:\n${docstring('        ', o.summary, firstParagraph(o.description), document)}        ${body}\n`
}

function resources(s: Surface): string {
	const byName = new Map(s.types.map((t) => [t.name, t]))
	let out = `# ${HEADER}\n\nfrom __future__ import annotations\n\nimport builtins\nimport collections.abc as abc\nfrom typing import TYPE_CHECKING, Any, Unpack, cast\n\nfrom ._core import NOT_GIVEN, AsyncCore, DocumentBody, NotGiven, RequestOptions, Spec, SyncCore, comma, omit, quote\nfrom ._pagination import AsyncPage, SyncPage\n\nif TYPE_CHECKING:\n    from .types import *  # noqa: F403\n\n_ = (Any, abc, builtins, NOT_GIVEN, NotGiven, comma, quote)\n`
	for (const asynchronous of [false, true]) {
		for (const r of s.resources) {
			const cls =
				(asynchronous ? 'Async' : '') +
				r.name.charAt(0).toUpperCase() +
				r.name.slice(1)
			const methods = r.operations.map((o) => method(o, byName, asynchronous))
			out += `\n\nclass ${cls}:\n${docstring('    ', firstParagraph(r.description) ?? `Sello Sign's ${r.name}.`)}\n    def __init__(self, core: ${asynchronous ? 'AsyncCore' : 'SyncCore'}) -> None:\n        self._core = core\n\n${methods.join('\n')}`
		}
		const base = asynchronous ? '_AsyncResources' : '_SyncResources'
		out += `\n\nclass ${base}:\n    \"\"\"Sello Sign's resources, as the client has them.\"\"\"\n\n    def __init__(self, core: ${asynchronous ? 'AsyncCore' : 'SyncCore'}) -> None:\n${s.resources
			.map(
				(r) =>
					`        self.${snake(r.name)} = ${asynchronous ? 'Async' : ''}${r.name.charAt(0).toUpperCase() + r.name.slice(1)}(core)\n`
			)
			.join('')}`
	}
	return out
}

export function emit(s: Surface): Record<string, string> {
	return {
		'python/src/sello_sign/types.py': types(s),
		'python/src/sello_sign/_resources.py': resources(s),
	}
}
