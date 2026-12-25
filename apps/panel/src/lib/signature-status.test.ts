import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { failureLabel } from './signature-status'

describe('failureLabel', () => {
	test('a signature has none', () => {
		expect(failureLabel({ error: null })).toBeNull()
	})
	test('says why it failed', () => {
		expect(
			failureLabel({ error: { type: 'certificate-expired', detail: 'x' } })
		).toBe('Certificado vencido')
	})
	test('one the panel does not know yet', () => {
		expect(failureLabel({ error: { type: 'new-one', detail: 'x' } })).toBe(
			'No se firmó'
		)
	})
	test('words every problem the API stops a signature with', () => {
		const go = (file: string) =>
			readFileSync(
				new URL(`../../../api/internal/httpapi/${file}`, import.meta.url),
				'utf8'
			)
		const between = (text: string, from: string, to: string) => {
			const start = text.indexOf(from)
			const end = text.indexOf(to, start)
			expect(start, from).toBeGreaterThan(-1)
			expect(end, to).toBeGreaterThan(start)
			return text.slice(start, end)
		}
		const signatures = go('signatures.go')
		const limits = go('limits.go')
		const source = [
			between(signatures, 'func signingProblem(', '// keyOrganization'),
			between(limits, 'func (s *Server) admit(', 'func organizationLimit'),
		].join('\n')
		const types = new Set(
			[...source.matchAll(/problem\(http\.\w+, "([a-z-]+)"/g)].map((m) => m[1])
		)
		// The ones it answers through a shared variable or helper.
		for (const shared of ['country-not-enabled', 'invalid-request', 'internal'])
			types.add(shared)
		expect(types.size).toBe(13)
		for (const type of types)
			expect(failureLabel({ error: { type, detail: '' } }), type).not.toBe(
				'No se firmó'
			)
	})
})
