/** The countries the panel names, and the name of each one's tax id. */
export const COUNTRIES: Record<string, { name: string; taxId: string }> = {
	CR: { name: 'Costa Rica', taxId: 'Cédula' },
	SV: { name: 'El Salvador', taxId: 'NIT' },
	GT: { name: 'Guatemala', taxId: 'NIT' },
	PA: { name: 'Panamá', taxId: 'RUC' },
	DO: { name: 'República Dominicana', taxId: 'RNC' },
	EC: { name: 'Ecuador', taxId: 'RUC' },
	BO: { name: 'Bolivia', taxId: 'NIT' },
	PE: { name: 'Perú', taxId: 'RUC' },
	CO: { name: 'Colombia', taxId: 'NIT' },
	UY: { name: 'Uruguay', taxId: 'RUT' },
	BR: { name: 'Brasil', taxId: 'CNPJ' },
	// Signed provisionally until the SAR publishes its protocols: the API
	// signs it only where SIGN_COUNTRIES names it, so it isn't offered.
	HN: { name: 'Honduras', taxId: 'RTN' },
}

/**
 * The ones offered by default, as the API's `SIGN_COUNTRIES` default
 * (`SV,DO,CR,PA,GT`), in alphabetical order of their Spanish names.
 */
export const OFFERED_COUNTRIES = ['CR', 'SV', 'GT', 'PA', 'DO'] as const

export const countryName = (code: string) => COUNTRIES[code]?.name ?? code
export const taxIdLabel = (code: string) =>
	COUNTRIES[code]?.taxId ?? 'Identificación tributaria'

/**
 * The countries whose documents are JSON, signed as a JWS: El Salvador's
 * DTE and Honduras's document (provisional until the SAR's protocols). The
 * rest, XML.
 */
const JSON_COUNTRIES: ReadonlySet<string> = new Set(['SV', 'HN'])

/** What a country's documents are, to sign them from the panel. */
export const documentFormat = (code: string): 'json' | 'xml' =>
	JSON_COUNTRIES.has(code) ? 'json' : 'xml'
