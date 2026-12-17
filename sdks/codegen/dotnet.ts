// The .NET SDK's generated part: sdks/dotnet/src/Sello.Sign/Generated.
import type {
	Field,
	NamedType,
	Operation,
	Param,
	Surface,
	TypeRef,
} from './ir.ts'
import { HEADER, enumMembers, firstParagraph, pascal, wrap } from './names.ts'

// Names that would clash in C#: System.Environment, ASP.NET's ProblemDetails.
const RENAMES: Record<string, string> = {
	Environment: 'SignEnvironment',
	ProblemDetails: 'ApiProblem',
}
export const csName = (n: string) => RENAMES[n] ?? n

const xml = (s: string) =>
	s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const summary = (indent: string, ...parts: (string | undefined)[]) => {
	const text = parts.filter(Boolean) as string[]
	if (!text.length) return ''
	const lines = text.flatMap((t, i) => [
		...(i ? ['<para/>'] : []),
		...wrap(xml(t), 110 - indent.length),
	])
	return `${indent}/// <summary>\n${lines.map((l) => `${indent}/// ${l}`).join('\n')}\n${indent}/// </summary>\n`
}

const camelArg = (n: string) => {
	const p = pascal(n)
	return p.charAt(0).toLowerCase() + p.slice(1)
}

export function csType(t: TypeRef, types: Map<string, NamedType>): string {
	switch (t.kind) {
		case 'string':
			return t.format === 'date-time' ? 'DateTimeOffset' : 'string'
		case 'integer':
			return t.format === 'int64' ? 'long' : 'int'
		case 'number':
			return 'double'
		case 'boolean':
			return 'bool'
		case 'ref':
			return csName(t.name)
		case 'array':
			return `List<${csType(t.items, types)}>`
		case 'map':
			return `Dictionary<string, ${csType(t.values, types)}>`
		case 'json':
			return 'object'
		case 'nullable':
			return `Optional<${csType(t.of, types)}>`
	}
}

const isValueType = (t: TypeRef, types: Map<string, NamedType>) =>
	t.kind === 'integer' ||
	t.kind === 'number' ||
	t.kind === 'boolean' ||
	(t.kind === 'string' && t.format === 'date-time') ||
	(t.kind === 'ref' && types.get(t.name)?.kind === 'enum') ||
	t.kind === 'nullable'

function property(
	f: Field,
	owner: string,
	types: Map<string, NamedType>
): string {
	let name = pascal(f.name)
	if (name === owner) name += 'Value'
	const type = csType(f.type, types)
	const attrs = [`[JsonPropertyName("${f.name}")]`]
	let decl: string
	if (f.type.kind === 'nullable') {
		attrs.push(
			'[JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]'
		)
		decl = `public ${type} ${name} { get; set; }`
	} else if (!f.required) decl = `public ${type}? ${name} { get; set; }`
	else if (isValueType(f.type, types))
		decl = `public ${type} ${name} { get; set; }`
	else if (f.type.kind === 'array' || f.type.kind === 'map')
		decl = `public ${type} ${name} { get; set; } = new();`
	else decl = `public ${type} ${name} { get; set; } = default!;`
	return (
		summary(
			'    ',
			firstParagraph(f.description) ?? `The <c>${f.name}</c> member.`
		) +
		attrs.map((a) => `    ${a}\n`).join('') +
		`    ${decl}\n`
	)
}

function namedType(t: NamedType, types: Map<string, NamedType>): string {
	const name = csName(t.name)
	if (t.kind === 'enum') {
		const members = enumMembers(t.values, t.names).map((m) => {
			let n = pascal(m.words)
			if (n === 'Value' || n === name || n === 'From') n += '_'
			return `    /// <summary><c>${xml(m.value)}</c></summary>\n    public static ${name} ${n} { get; } = new(${JSON.stringify(m.value)});\n`
		})
		return (
			summary(
				'',
				firstParagraph(t.description) ?? name,
				t.extensible
					? "An extensible enum: the API may answer with a value it doesn't list, which is kept as it came."
					: undefined
			) +
			`/// <param name="Value">The value as the API writes it.</param>\n[JsonConverter(typeof(StringEnumConverter<${name}>))]\npublic readonly record struct ${name}(string Value) : IStringEnum<${name}>\n{\n${members.join('\n')}\n    /// <inheritdoc/>\n    public static ${name} From(string value) => new(value);\n\n    /// <inheritdoc/>\n    public override string ToString() => Value;\n\n    /// <summary>The value <paramref name="value"/>.</summary>\n    public static implicit operator ${name}(string value) => new(value);\n}\n`
		)
	}
	return (
		summary('', firstParagraph(t.description) ?? name) +
		`public sealed class ${name}\n{\n${t.fields.map((f) => property(f, name, types)).join('\n')}}\n`
	)
}

export const paramsName = (o: Operation) =>
	`${pascal(o.resource)}${pascal(o.method)}Params`

function queryType(q: Param, types: Map<string, NamedType>): string {
	const t = q.type
	if (t.kind === 'array') return `IList<${csType(t.items, types)}>?`
	return `${csType(t, types)}?`
}

function params(o: Operation, types: Map<string, NamedType>): string {
	if (!o.query.length) return ''
	return (
		summary('', `The query of <c>${o.resource}.${o.method}</c>.`) +
		`public sealed class ${paramsName(o)}\n{\n${o.query
			.map(
				(q) =>
					summary(
						'    ',
						firstParagraph(q.description) ?? `The <c>${q.name}</c> member.`
					) +
					`    public ${queryType(q, types)} ${pascal(q.name)} { get; set; }\n`
			)
			.join('\n')}}\n`
	)
}

const USINGS = `// <auto-generated>
// ${HEADER}
// </auto-generated>

#nullable enable

using System;
using System.Collections.Generic;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace Sello.Sign;
`

function models(s: Surface): string {
	const byName = new Map(s.types.map((t) => [t.name, t]))
	const ops = s.resources.flatMap((r) => r.operations)
	const problems =
		summary(
			'',
			'The problem types Sello Sign answers with, to compare with <see cref="SelloSignApiException.Type"/>.'
		) +
		`public static class ProblemTypes\n{\n${s.problems.map((p) => summary('    ', firstParagraph(p.description) ?? p.name) + `    public const string ${p.name} = ${JSON.stringify(p.type)};\n`).join('\n')}}\n`
	return [
		USINGS,
		...s.types.map((t) => namedType(t, byName)),
		...ops.map((o) => params(o, byName)).filter(Boolean),
		problems,
	].join('\n')
}

function method(o: Operation, types: Map<string, NamedType>): string {
	const name = pascal(o.method)
	const args = [
		...o.headers.map((h) => `string ${camelArg(h.name)}`),
		...o.pathParams.map((p) => `string ${camelArg(p.name)}`),
	]
	if (o.document) args.push('object document')
	if (o.body) args.push(`${csType(o.body.type, types)} body`)
	if (o.query.length) args.push(`${paramsName(o)}? query = null`)
	args.push(
		'RequestOptions? options = null',
		'CancellationToken cancellationToken = default'
	)
	// The workspace stays {workspace_id}, which the client fills with its own.
	const path = o.pathParams.length
		? `$"${o.path.replace(/\{(\w+)\}/g, (_, n) => (n === 'workspace_id' ? '{{workspace_id}}' : `{Uri.EscapeDataString(${camelArg(n)})}`))}"`
		: `"${o.path}"`
	const init: string[] = []
	if (o.headers.length)
		init.push(
			`Headers = new() { ${o.headers.map((h) => `["${h.header}"] = ${camelArg(h.name)}`).join(', ')} }`
		)
	if (o.query.length) init.push('Query = q')
	if (o.body) init.push('Body = body')
	if (o.document) init.push('Document = document')
	init.push(`RetrySafe = ${o.retrySafe}`)
	const spec = `new RequestSpec("${o.http}", ${path}) { ${init.join(', ')} }`
	const query = o.query.length
		? `        var q = new List<KeyValuePair<string, string>>();\n        if (query is not null)\n        {\n${o.query
				.map(
					(p) =>
						`            Query.Add(q, "${p.name}", query.${pascal(p.name)}${p.type.kind === 'array' ? `, ${!!p.commaSeparated}` : ''});\n`
				)
				.join('')}        }\n`
		: ''
	let ret: string
	let call: string
	if (o.page) {
		const item = csType(o.page.items, types)
		ret = `Task<Page<${item}>>`
		call = `_client.PageAsync<${item}>(${spec}, options, cancellationToken)`
	} else if (o.response.kind === 'json') {
		const t = csType(o.response.type, types)
		ret = `Task<${t}>`
		call = `_client.RequestAsync<${t}>(${spec}, options, cancellationToken)`
	} else {
		ret = 'Task'
		call = `_client.RequestAsync(${spec}, options, cancellationToken)`
	}
	const document = o.document
		? 'The document is a string or a byte[], sent as it is —XML if it starts with &lt;, JSON if not—, or any other value, a JsonNode or a JsonElement among them, serialized with System.Text.Json.'
		: undefined
	let out =
		summary('    ', o.summary, firstParagraph(o.description), document) +
		`    public ${ret} ${name}Async(${args.join(', ')})\n    {\n${query}        return ${call};\n    }\n`
	if (o.page) {
		const item = csType(o.page.items, types)
		out +=
			'\n' +
			summary(
				'    ',
				`Every ${item} of every page of ${name}Async, asking for each page as it's needed.`
			) +
			`    public IAsyncEnumerable<${item}> ${name}AutoPagingAsync(${args.join(', ')})\n    {\n${query}        return _client.AutoPageAsync<${item}>(${spec}, options, cancellationToken);\n    }\n`
	}
	return out
}

function resources(s: Surface): string {
	const byName = new Map(s.types.map((t) => [t.name, t]))
	let out = USINGS
	for (const r of s.resources) {
		const cls = `${pascal(r.name)}Resource`
		const methods = r.operations.map((o) => method(o, byName))
		out += `\n${summary('', firstParagraph(r.description) ?? `Sello Sign's ${r.name}.`)}public sealed class ${cls}\n{\n    private readonly SelloSignClient _client;\n\n    internal ${cls}(SelloSignClient client) => _client = client;\n\n${methods.join('\n')}}\n`
	}
	out += `\npublic sealed partial class SelloSignClient\n{\n${s.resources
		.map(
			(r) =>
				`${summary('    ', firstParagraph(r.description) ?? `Sello Sign's ${r.name}.`)}    public ${pascal(r.name)}Resource ${pascal(r.name)} { get; private set; } = default!;\n`
		)
		.join(
			'\n'
		)}\n    private void InitResources()\n    {\n${s.resources.map((r) => `        ${pascal(r.name)} = new ${pascal(r.name)}Resource(this);\n`).join('')}    }\n}\n`
	return out
}

export function emit(s: Surface): Record<string, string> {
	return {
		'dotnet/src/Sello.Sign/Generated/Models.g.cs': models(s),
		'dotnet/src/Sello.Sign/Generated/Resources.g.cs': resources(s),
	}
}
