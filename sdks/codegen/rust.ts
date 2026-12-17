// The Rust SDK's generated part: sdks/rust/src/types.rs and resources.rs.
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
	pascal,
	screaming,
	snake,
	wrap,
} from './names.ts'

const KEYWORDS = new Set([
	'as',
	'async',
	'await',
	'break',
	'const',
	'continue',
	'crate',
	'dyn',
	'else',
	'enum',
	'extern',
	'false',
	'fn',
	'for',
	'if',
	'impl',
	'in',
	'let',
	'loop',
	'match',
	'mod',
	'move',
	'mut',
	'pub',
	'ref',
	'return',
	'static',
	'struct',
	'super',
	'trait',
	'true',
	'type',
	'unsafe',
	'use',
	'where',
	'while',
	'abstract',
	'become',
	'box',
	'do',
	'final',
	'macro',
	'override',
	'priv',
	'try',
	'typeof',
	'unsized',
	'virtual',
	'yield',
	'gen',
])
const ident = (n: string) => (KEYWORDS.has(n) ? `r#${n}` : n)

const docs = (indent: string, ...parts: (string | undefined)[]) =>
	parts
		.filter(Boolean)
		.map((p) =>
			wrap(p!.replaceAll('[', '\\[').replaceAll(']', '\\]'), 96 - indent.length)
				.map((l) => `${indent}/// ${l}`)
				.join('\n')
		)
		.join(`\n${indent}///\n`) + (parts.some(Boolean) ? '\n' : '')

export function rsType(t: TypeRef): string {
	switch (t.kind) {
		case 'string':
			return 'String'
		case 'integer':
			return t.format === 'int32' ? 'i32' : 'i64'
		case 'number':
			return 'f64'
		case 'boolean':
			return 'bool'
		case 'ref':
			return t.name
		case 'array':
			return `Vec<${rsType(t.items)}>`
		case 'map':
			return `BTreeMap<String, ${rsType(t.values)}>`
		case 'json':
			return 'serde_json::Value'
		case 'nullable':
			return `Option<Option<${rsType(t.of)}>>`
	}
}

function defaultable(
	t: NamedType,
	types: Map<string, NamedType>,
	seen = new Set<string>()
): boolean {
	if (t.kind === 'enum') return false
	if (seen.has(t.name)) return true
	seen.add(t.name)
	return t.fields.every((f) => {
		if (!f.required || f.type.kind === 'nullable') return true
		if (f.type.kind === 'ref') {
			const r = types.get(f.type.name)
			return !!r && defaultable(r, types, seen)
		}
		return true
	})
}

function field(f: Field): string {
	let attr = ''
	let type = rsType(f.type)
	if (f.type.kind === 'nullable')
		attr =
			'    #[serde(default, skip_serializing_if = "Option::is_none", with = "crate::nullable")]\n'
	else if (!f.required) {
		attr = '    #[serde(default, skip_serializing_if = "Option::is_none")]\n'
		type = `Option<${type}>`
	}
	const name = snake(f.name)
	const rename =
		name !== f.name ? `    #[serde(rename = ${JSON.stringify(f.name)})]\n` : ''
	return (
		docs('    ', firstParagraph(f.description)) +
		rename +
		attr +
		`    pub ${ident(name)}: ${type},\n`
	)
}

function namedType(t: NamedType, types: Map<string, NamedType>): string {
	if (t.kind === 'enum') {
		const members = enumMembers(t.values, t.names).map((m) => ({
			...m,
			variant: pascal(m.words),
		}))
		const asStr = members
			.map(
				(m) => `            Self::${m.variant} => ${JSON.stringify(m.value)},\n`
			)
			.join('')
		const display = `impl std::fmt::Display for ${t.name} {\n    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {\n        f.write_str(self.as_str())\n    }\n}\n`
		if (!t.extensible)
			return (
				docs('', firstParagraph(t.description)) +
				`#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]\npub enum ${t.name} {\n${members.map((m) => `    #[serde(rename = ${JSON.stringify(m.value)})]\n    ${m.variant},\n`).join('')}}\n\nimpl ${t.name} {\n    /// The value as the API writes it.\n    pub fn as_str(&self) -> &'static str {\n        match self {\n${asStr}        }\n    }\n}\n\n${display}`
			)
		const other = members.some((m) => m.variant === 'Other')
			? 'Unknown'
			: 'Other'
		return (
			docs(
				'',
				firstParagraph(t.description),
				`An extensible enum: a value this version doesn't list is \`${other}\`.`
			) +
			`#[derive(Debug, Clone, PartialEq, Eq, Hash)]\npub enum ${t.name} {\n${members.map((m) => `    /// \`${m.value}\`\n    ${m.variant},\n`).join('')}    /// A value this version doesn't list.\n    ${other}(String),\n}\n\n` +
			`impl ${t.name} {\n    /// The value as the API writes it.\n    pub fn as_str(&self) -> &str {\n        match self {\n${asStr}            Self::${other}(s) => s,\n        }\n    }\n}\n\n` +
			`impl From<&str> for ${t.name} {\n    fn from(s: &str) -> Self {\n        match s {\n${members.map((m) => `            ${JSON.stringify(m.value)} => Self::${m.variant},\n`).join('')}            other => Self::${other}(other.to_string()),\n        }\n    }\n}\n\n` +
			`${display}\nimpl Serialize for ${t.name} {\n    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {\n        s.serialize_str(self.as_str())\n    }\n}\n\nimpl<'de> Deserialize<'de> for ${t.name} {\n    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {\n        Ok(String::deserialize(d)?.as_str().into())\n    }\n}\n`
		)
	}
	const derives = [
		'Debug',
		'Clone',
		'PartialEq',
		'Serialize',
		'Deserialize',
		...(defaultable(t, types) ? ['Default'] : []),
	]
	return (
		docs('', firstParagraph(t.description)) +
		`#[derive(${derives.join(', ')})]\npub struct ${t.name} {\n${t.fields.map(field).join('')}}\n`
	)
}

export const paramsName = (o: Operation) =>
	`${pascal(o.resource)}${pascal(o.method)}Params`

const queryType = (q: Param) =>
	q.type.kind === 'array'
		? `Option<Vec<${rsType(q.type.items)}>>`
		: `Option<${rsType(q.type)}>`

function params(o: Operation): string {
	if (!o.query.length) return ''
	return (
		docs('', `The query of \`${o.resource}.${o.method}\`.`) +
		`#[derive(Debug, Clone, Default)]\npub struct ${paramsName(o)} {\n${o.query.map((q) => docs('    ', firstParagraph(q.description)) + `    pub ${ident(q.name)}: ${queryType(q)},\n`).join('')}}\n`
	)
}

function types(s: Surface): string {
	const byName = new Map(s.types.map((t) => [t.name, t]))
	const ops = s.resources.flatMap((r) => r.operations)
	const hasMap = (t: TypeRef): boolean =>
		t.kind === 'map' ||
		(t.kind === 'array' && hasMap(t.items)) ||
		(t.kind === 'nullable' && hasMap(t.of))
	const maps = s.types.some(
		(t) => t.kind === 'object' && t.fields.some((f) => hasMap(f.type))
	)
	const problems = `/// The problem types Sello Sign answers with, to compare with \`ApiError::problem.r#type\`.\npub mod problem_types {\n${s.problems
		.map(
			(p) =>
				docs('    ', firstParagraph(p.description)) +
				`    pub const ${screaming(p.name)}: &str = ${JSON.stringify(p.type)};\n`
		)
		.join('')}}\n`
	return [
		`// ${HEADER}\n\n#![allow(clippy::all, rustdoc::all)]\n\n${maps ? 'use std::collections::BTreeMap;\n\n' : ''}use serde::{Deserialize, Serialize};\n`,
		...s.types.map((t) => namedType(t, byName)),
		...ops.map(params).filter(Boolean),
		problems,
	].join('\n')
}

function method(o: Operation): string {
	const args = [
		'&self',
		...o.headers.map((h) => `${ident(snake(h.name))}: &str`),
		...o.pathParams.map((p) => `${ident(snake(p.name))}: &str`),
	]
	if (o.document) args.push('document: impl Into<Document>')
	if (o.body) args.push(`body: &${rsType(o.body.type)}`)
	if (o.query.length) args.push(`params: ${paramsName(o)}`)
	// The workspace stays {workspace_id}, which the client fills with its own.
	const path = o.pathParams.length
		? `format!(${JSON.stringify(o.path.replace(/\{(\w+)\}/g, (_, n) => (n === 'workspace_id' ? '{{workspace_id}}' : '{}')))}, ${o.pathParams.map((p) => `seg(${ident(snake(p.name))})`).join(', ')})`
		: `${JSON.stringify(o.path)}.to_string()`
	const mutable = o.headers.length || o.query.length || !o.retrySafe
	const lines = [
		`let ${mutable ? 'mut ' : ''}spec = Spec::new(Method::${o.http}, ${path})${o.body ? '.body(body)' : ''}${o.document ? '.document(document.into())' : ''};`,
	]
	for (const h of o.headers)
		lines.push(
			`spec.headers.push((${JSON.stringify(h.header)}, ${ident(snake(h.name))}.to_string()));`
		)
	if (o.query.length) {
		lines.unshift(
			'let mut q = Query::default();',
			...o.query.map((q) =>
				q.type.kind === 'array'
					? `q.add_all(${JSON.stringify(q.name)}, &params.${ident(q.name)}, ${!!q.commaSeparated});`
					: `q.add(${JSON.stringify(q.name)}, params.${ident(q.name)}.as_ref());`
			)
		)
		lines.push('spec.query = q.0;')
	}
	if (!o.retrySafe) lines.push('spec.retry_safe = false;')
	const out = o.page
		? `PageOf<${rsType(o.page.items)}>`
		: o.response.kind === 'json'
			? `Json<${rsType(o.response.type)}>`
			: 'Empty'
	const stream = o.page
		? 'Its `into_stream()` goes through every item of every page.'
		: undefined
	const document = o.document
		? 'The document is a [`Document`]: a JSON value, or a text sent as it is —XML if it starts with `<`, JSON if not—.'
		: undefined
	return (
		docs('    ', o.summary, firstParagraph(o.description), document, stream) +
		`    pub fn ${snake(o.method)}(${args.join(', ')}) -> Request<'a, ${out}> {\n${lines.map((l) => `        ${l}\n`).join('')}        self.client.request(spec)\n    }\n`
	)
}

function resources(s: Surface): string {
	let out = `// ${HEADER}\n\n#![allow(clippy::all, rustdoc::all, unused_mut)]\n\nuse reqwest::Method;\n\nuse crate::client::{seg, Client, Document, Empty, Json, PageOf, Query, Request, Spec};\nuse crate::types::*;\n`
	for (const r of s.resources) {
		const cls = pascal(r.name)
		const methods = r.operations.map((o) => method(o))
		out += `\n${docs('', firstParagraph(r.description) ?? `Sello Sign's ${r.name}.`)}pub struct ${cls}<'a> {\n    client: &'a Client,\n}\n\nimpl<'a> ${cls}<'a> {\n${methods.join('\n')}}\n`
	}
	out += `\nimpl Client {\n${s.resources.map((r) => `${docs('    ', firstParagraph(r.description) ?? `Sello Sign's ${r.name}.`)}    pub fn ${snake(r.name)}(&self) -> ${pascal(r.name)}<'_> {\n        ${pascal(r.name)} { client: self }\n    }\n`).join('\n')}}\n`
	return out
}

export function emit(s: Surface): Record<string, string> {
	return {
		'rust/src/types.rs': types(s),
		'rust/src/resources.rs': resources(s),
	}
}
