// Package countries builds the registry of every country Sign knows: the
// ones it signs for and, until their signer is written, the ones it only
// registers (signing.NotImplemented; none today). Honduras signs with
// Sello's provisional choices until the SAR publishes its protocols. Which
// ones the API offers is its configuration (SIGN_COUNTRIES), and Honduras
// isn't among the default ones.
package countries

import (
	"proxima.la/sello/sign/internal/signing"
	"proxima.la/sello/sign/internal/signing/countries/bo"
	"proxima.la/sello/sign/internal/signing/countries/br"
	"proxima.la/sello/sign/internal/signing/countries/co"
	"proxima.la/sello/sign/internal/signing/countries/cr"
	"proxima.la/sello/sign/internal/signing/countries/do"
	"proxima.la/sello/sign/internal/signing/countries/ec"
	"proxima.la/sello/sign/internal/signing/countries/gt"
	"proxima.la/sello/sign/internal/signing/countries/hn"
	"proxima.la/sello/sign/internal/signing/countries/pa"
	"proxima.la/sello/sign/internal/signing/countries/pe"
	"proxima.la/sello/sign/internal/signing/countries/sv"
	"proxima.la/sello/sign/internal/signing/countries/uy"
)

// Registry holds all of them.
func Registry() *signing.Registry {
	return signing.NewRegistry(
		bo.New(), br.New(), co.New(), cr.New(), do.New(), ec.New(),
		gt.New(), hn.New(), pa.New(), pe.New(), sv.New(), uy.New(),
	)
}
