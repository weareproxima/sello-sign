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
	// Every one signs but Honduras, registered until the SAR publishes how
	// its documents are signed.
	for _, code := range r.Codes() {
		c, _ := r.Lookup(code)
		if got, want := signing.Implemented(c), code != "HN"; got != want {
			t.Errorf("%s: implemented = %v, want %v", code, got, want)
		}
	}
}

func TestHonduras(t *testing.T) {
	hn, ok := Registry().Lookup("hn")
	if !ok || hn.Code() != "HN" {
		t.Fatalf("Honduras isn't registered: %v", hn)
	}
	if _, _, err := hn.ParseCertificate(signing.Upload{Data: []byte("x")}); !errors.Is(err, signing.ErrNotImplemented) {
		t.Errorf("certificate: %v", err)
	}
	if _, err := hn.Sign(signing.Material{}, []byte(`{"a":1}`), "application/json", signing.Options{}); !errors.Is(err, signing.ErrNotImplemented) {
		t.Errorf("sign: %v", err)
	}
	if _, err := hn.Verify(signing.Material{}, []byte("x")); !errors.Is(err, signing.ErrNotImplemented) {
		t.Errorf("verify: %v", err)
	}
}
