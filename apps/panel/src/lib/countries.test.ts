import { describe, expect, it } from 'vitest'
import {
	COUNTRIES,
	OFFERED_COUNTRIES,
	countryName,
	documentFormat,
	taxIdLabel,
} from './countries'

describe('countries', () => {
	it('names Honduras and its RTN, without offering it', () => {
		expect(COUNTRIES.HN).toEqual({ name: 'Honduras', taxId: 'RTN' })
		expect(countryName('HN')).toBe('Honduras')
		expect(taxIdLabel('HN')).toBe('RTN')
		expect(OFFERED_COUNTRIES as readonly string[]).not.toContain('HN')
	})

	it('knows whose documents are JSON', () => {
		expect(documentFormat('SV')).toBe('json')
		expect(documentFormat('HN')).toBe('json')
		for (const code of Object.keys(COUNTRIES).filter(
			(c) => c !== 'SV' && c !== 'HN'
		))
			expect(documentFormat(code)).toBe('xml')
	})
})
