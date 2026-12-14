package countries

import (
	"errors"
	"strings"
	"testing"

	"proxima.la/sello/sign/internal/signing"
)

func TestRegistry(t *testing.T) {
	r := Registry()
	if got, want := strings.Join(r.Codes(), ","), "BO,BR,CO,CR,DO,EC,GT,HN,PA,PE,SV,UY"; got != want {
		t.Fatalf("codes = %s, want %s", got, want)
	}
	// Every one signs, Honduras with Sello's provisional choices.
	for _, code := range r.Codes() {
		c, _ := r.Lookup(code)
		if !signing.Implemented(c) {
			t.Errorf("%s isn't implemented", code)
		}
	}
}

// Honduras is registered and signs, provisionally until the SAR publishes
// its protocols (countries/hn tests how).
func TestHonduras(t *testing.T) {
	hn, ok := Registry().Lookup("hn")
	if !ok || hn.Code() != "HN" || !signing.Implemented(hn) {
		t.Fatalf("Honduras isn't registered with its signer: %v", hn)
	}
	if _, err := hn.Sign(signing.Material{}, []byte(`{"a":1}`), "application/json", signing.Options{}); errors.Is(err, signing.ErrNotImplemented) || !errors.Is(err, signing.ErrInvalidCertificate) {
		t.Errorf("sign without material: %v", err)
	}
}
