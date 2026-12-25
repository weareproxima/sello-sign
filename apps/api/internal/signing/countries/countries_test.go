package countries

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"proxima.la/sello/sign/internal/signing"
	"proxima.la/sello/sign/internal/signing/signingtest"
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

// Identify says of every reference document what Sign answers of it, except
// the ID that Sign makes up when the document brings none.
func TestIdentify(t *testing.T) {
	r := Registry()
	for _, code := range r.Codes() {
		c, _ := r.Lookup(code)
		m := signingtest.Load(t, strings.ToLower(code))
		material := signingtest.Material(t)
		// Honduras' certificate names the taxpayer.
		if pem, err := os.ReadFile(filepath.Join(signingtest.Dir(), "vectors", strings.ToLower(code), "cert.pem")); err == nil {
			if material, err = signing.ParseKeyAndCertificate(signing.Upload{Data: append(signingtest.KeyPEM(t), pem...)}); err != nil {
				t.Fatal(err)
			}
		}
		identified := 0
		for _, tc := range m.Cases {
			body := tc.Input(t)
			got := c.Identify(body, tc.ContentType)
			signed, err := c.Sign(material, body, tc.ContentType, signing.Options{})
			if err != nil {
				continue
			}
			if got.Type != signed.Document.Type || got.ID != "" && got.ID != signed.Document.ID {
				t.Errorf("%s %s: identified %+v, signed as %+v", code, tc.Name, got, signed.Document)
			}
			if again, err := c.Sign(material, body, tc.ContentType, signing.Options{}); err != nil {
				t.Errorf("%s %s: signing it again: %v", code, tc.Name, err)
			} else if made := again.Document.ID != signed.Document.ID; made != (got.ID == "") {
				t.Errorf("%s %s: identified as %q; Sign made up its ID: %v", code, tc.Name, got.ID, made)
			}
			if got.ID != "" {
				identified++
			}
		}
		if identified == 0 {
			t.Errorf("%s: no reference document was identified", code)
		}
	}
}

// What can't be read identifies nothing, and never panics: the log asks it
// of anything that was sent.
func TestIdentifyUnreadable(t *testing.T) {
	r := Registry()
	deepJSON, deepXML := strings.Repeat("[", 10<<20), strings.Repeat("<a>", 3<<20)
	for _, code := range r.Codes() {
		c, _ := r.Lookup(code)
		for _, ct := range []string{"application/xml", "application/json", "", "text/plain"} {
			for _, body := range []string{"", "x", "{", "null", "[]", "{}", "1", `"a"`, "<", "<a", "<a/>", "<a></b>", "\xff\xfe", "\xef\xbb\xbf",
				`{"identificacion":null}`, `{"identificacion":{"codigoGeneracion":1,"tipoDte":null}}`, `{"caee":5,"emisor":[]}`, `{"tipo":"ANULACION"}`,
				"<CFE_Adenda/>", "<Invoice/>", "<GTDocumento/>", "<NFe><infNFe Id=''/></NFe>", "<!-- c -->", "<?xml version='1.0'?>",
				"<?>", "<a><?></a>", deepJSON, deepXML} {
				if d := c.Identify([]byte(body), ct); d.ID != "" {
					t.Errorf("%s: %.80q as %q is %+v", code, body, ct, d)
				}
			}
		}
		if d := c.Identify([]byte("<a"), "application/xml"); d != (signing.Document{}) {
			t.Errorf("%s: a broken XML is %+v", code, d)
		}
	}
	if d := signing.NotImplemented("ZZ").Identify([]byte("{}"), "application/json"); d != (signing.Document{}) {
		t.Errorf("a country without a signer identified %+v", d)
	}
}
