// Package hn registers Honduras without its signer. Its norm, the Acuerdo
// 739-2026 of the Secretaría de Finanzas (La Gaceta 37,314, 2026-12-07),
// makes the electronic tax document a JSON with its JSON Schema (art. 58),
// signed with the taxpayer's advanced electronic signature certified by the
// SAR (arts. 4 num. 46 and 35-A). The signature's format, the certificate
// and its services are left to the SAR's technological protocols, not
// published yet: until they are, Sign knows the country but neither reads
// its certificates nor signs its documents.
package hn

import "proxima.la/sello/sign/internal/signing"

// New returns the country's placeholder, which answers
// signing.ErrNotImplemented.
func New() signing.Country { return signing.NotImplemented("HN") }
