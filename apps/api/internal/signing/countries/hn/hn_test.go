package hn

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"software.sslmate.com/src/go-pkcs12"

	"proxima.la/sello/sign/internal/signing"
	"proxima.la/sello/sign/internal/signing/jws"
	"proxima.la/sello/sign/internal/signing/signingtest"
)

const rtn = "08011999123456"

// factura is a Factura in Sello provisional v1, pretty-printed, as the
// platform would write it.
const factura = `{
  "version": 1,
  "ambiente": "00",
  "numero": "000-001-01-00000124",
  "cai": "35A1B2-C3D4E5-F6A7B8-C9D0E1-F2A3B4-C5",
  "rangoAutorizado": {"desde": "000-001-01-00000001", "hasta": "000-001-01-00005000"},
  "fechaLimiteEmision": "2027-06-30",
  "caee": "5042026121408011999123456000001010000012412345678",
  "emisor": {"rtn": "08011999123456", "nombre": "Empresa de Prueba, S. de R.L.", "establecimiento": "000"},
  "tipoDocumento": "01",
  "fechaEmision": "2026-12-14T10:30:00-06:00",
  "moneda": "HNL",
  "receptor": {"nombre": "CONSUMIDOR FINAL"},
  "detalle": [{"linea": 1, "descripcion": "Café molido", "cantidad": "2", "precioUnitario": "150.00", "isv": "15", "importe": "300.00"}],
  "resumen": {"isv15": "45.00", "total": "345.00", "totalLetras": "TRESCIENTOS CUARENTA Y CINCO LEMPIRAS"},
  "condicionPago": "CONTADO"
}`

const caee = "5042026121408011999123456000001010000012412345678"

// certificate is a certificate for the fixture key of the RTN, as
// tools/devcert -hn would make it.
func certificate(t testing.TB, serial string) *x509.Certificate {
	t.Helper()
	return signingtest.Issue(t, pkix.Name{CommonName: "EMPRESA DE PRUEBA S DE RL", SerialNumber: serial, Country: []string{"HN"}})
}

func material(t testing.TB, serial string) signing.Material {
	t.Helper()
	m, _, err := New().ParseCertificate(signing.Upload{Data: signingtest.PKCS12(t, certificate(t, serial), "1234", false), Password: "1234"})
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// signingtestPKCS12 packs a key other than the fixture's.
func signingtestPKCS12(t testing.TB, key *rsa.PrivateKey, cert *x509.Certificate) []byte {
	t.Helper()
	data, err := pkcs12.Modern2023.Encode(key, cert, nil, "1234")
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func compact(t testing.TB, s string) string {
	t.Helper()
	var b bytes.Buffer
	if err := json.Compact(&b, []byte(s)); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func TestParseCertificate(t *testing.T) {
	// A .p12 (modern and legacy) with its PIN, and a PEM; a wrong PIN.
	signingtest.CheckParse(t, New(), certificate(t, rtn), rtn)

	// The RTN is exactly the serialNumber's 14 digits: a certificate of
	// another RTN reads (the API refuses it for another organization), one
	// without an RTN there doesn't.
	other := certificate(t, "08011999654321")
	_, info, err := New().ParseCertificate(signing.Upload{Data: signingtest.PKCS12(t, other, "1234", false), Password: "1234"})
	if err != nil || info.TaxID != "08011999654321" {
		t.Errorf("another RTN: %q %v", info.TaxID, err)
	}
	for _, serial := range []string{"", "0801-1999-123456", "RTN08011999123456", "0801199912345", "080119991234567", " 08011999123456"} {
		_, _, err := New().ParseCertificate(signing.Upload{Data: signingtest.PKCS12(t, certificate(t, serial), "1234", false), Password: "1234"})
		if !errors.Is(err, signing.ErrInvalidCertificate) {
			t.Errorf("serialNumber %q: %v", serial, err)
		}
	}
	two := signingtest.Issue(t, pkix.Name{CommonName: "DOS", ExtraNames: []pkix.AttributeTypeAndValue{
		signingtest.ExtraName(signing.OIDSerialNumber, rtn), signingtest.ExtraName(signing.OIDSerialNumber, "08011999654321"),
	}})
	if _, _, err := New().ParseCertificate(signing.Upload{Data: signingtest.PKCS12(t, two, "1234", false), Password: "1234"}); !errors.Is(err, signing.ErrInvalidCertificate) {
		t.Errorf("two serialNumbers: %v", err)
	}

	// A key RS256 doesn't sign with isn't kept.
	small, err := rsa.GenerateKey(rand.Reader, 1024)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{SerialNumber: rtn}, NotBefore: time.Now(), NotAfter: time.Now().Add(time.Hour)}
	der, _ := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &small.PublicKey, small)
	weak, _ := x509.ParseCertificate(der)
	p12 := signingtestPKCS12(t, small, weak)
	if _, _, err := New().ParseCertificate(signing.Upload{Data: p12, Password: "1234"}); !errors.Is(err, signing.ErrInvalidCertificate) {
		t.Errorf("a 1024-bit key: %v", err)
	}

	// Garbage.
	if _, _, err := New().ParseCertificate(signing.Upload{Data: []byte("x")}); !errors.Is(err, signing.ErrInvalidCertificate) {
		t.Errorf("garbage: %v", err)
	}
}

// The reference signatures of the four documents Honduras signs, made by
// another implementation (tools/vectors/hn.ts, with node:crypto), with the
// fixture key and a certificate of the RTN.
func TestVectors(t *testing.T) {
	cert, err := os.ReadFile(filepath.Join(signingtest.Dir(), "vectors", "hn", "cert.pem"))
	if err != nil {
		t.Fatal(err)
	}
	m, info, err := New().ParseCertificate(signing.Upload{Data: append(signingtest.KeyPEM(t), cert...)})
	if err != nil || info.TaxID != rtn {
		t.Fatalf("certificate: %q %v", info.TaxID, err)
	}
	signingtest.Run(t, New(), "hn", signingtest.Expect{Material: &m, NoHelium: true})

	// What Sign reads of each: a note's are its own, not those of the
	// Factura it modifies; an annulment's, its code and the annulled CAEE.
	const issuedAt = "2026-12-14T10:30:00-06:00"
	want := map[string]metadata{
		"factura": {CAEE: caee, Number: "000-001-01-00000124", Type: "01", IssuedAt: issuedAt},
		"nota-credito": {
			CAEE: "5042026121408011999123456000001060000000712345678", Number: "000-001-06-00000007", Type: "06", IssuedAt: issuedAt,
		},
		"nota-debito": {
			CAEE: "5042026121408011999123456000001070000000312345678", Number: "000-001-07-00000003", Type: "07", IssuedAt: issuedAt,
		},
		"anulacion": {
			Kind: "ANULACION", AnnulmentCode: "7D0C2E5A-91B4-4F3E-8A6D-2C5B1E0F9A37", AnnulledCAEE: caee, IssuedAt: "2026-12-14T15:45:00-06:00",
		},
	}
	cases := signingtest.Load(t, "hn").Cases
	if len(cases) != len(want) {
		t.Errorf("%d vectors, want %d", len(cases), len(want))
	}
	for _, c := range cases {
		w := want[c.Name]
		w.IssuerRTN, w.Environment, w.hasIssuerRTN, w.hasEnvironment = rtn, "00", true, true
		if md, err := readMetadata(c.Input(t)); err != nil || md != w {
			t.Errorf("%s: metadata = %+v %v\nwant %+v", c.Name, md, err, w)
		}
	}
}

func TestSign(t *testing.T) {
	m := material(t, rtn)
	signed, err := New().Sign(m, []byte("\xef\xbb\xbf"+factura), "application/json", signing.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if signed.ContentType != "application/jose" || signed.Document != (signing.Document{ID: caee, Type: "01"}) {
		t.Fatalf("signed = %+v", signed.Document)
	}

	// The header, exactly; the payload, the document without its
	// whitespace, keys and values as they came.
	tok, err := jws.Parse(string(signed.Signature))
	if err != nil {
		t.Fatal(err)
	}
	want := `{"alg":"RS256","typ":"JOSE","x5c":["` + base64.StdEncoding.EncodeToString(m.Certificate.Raw) + `"]}`
	if string(tok.Header) != want {
		t.Errorf("header = %s\nwant %s", tok.Header, want)
	}
	if string(tok.Payload) != compact(t, factura) {
		t.Errorf("payload = %s", tok.Payload)
	}
	if !tok.Verify(m.Certificate.PublicKey, jws.RS256) {
		t.Error("the signature isn't the certificate's")
	}
	// The certificate in x5c is the signer's, as any verifier reads it.
	var h struct{ X5C []string }
	_ = json.Unmarshal(tok.Header, &h)
	der, _ := base64.StdEncoding.DecodeString(h.X5C[0])
	if cert, err := x509.ParseCertificate(der); err != nil || !cert.Equal(m.Certificate) {
		t.Errorf("x5c: %v", err)
	}

	// The same document, compact or not, signs the same.
	again, err := New().Sign(m, []byte(compact(t, factura)), "application/json", signing.Options{})
	if err != nil || !bytes.Equal(again.Signature, signed.Signature) {
		t.Errorf("compact: %v", err)
	}
}

func TestMetadata(t *testing.T) {
	md, err := readMetadata([]byte(compact(t, factura)))
	if err != nil {
		t.Fatal(err)
	}
	want := metadata{
		CAEE: caee, Number: "000-001-01-00000124", Type: "01", IssuerRTN: rtn,
		IssuedAt: "2026-12-14T10:30:00-06:00", Environment: "00", hasIssuerRTN: true, hasEnvironment: true,
	}
	if md != want {
		t.Fatalf("metadata = %+v", md)
	}
	if err := md.check(rtn); err != nil {
		t.Fatal(err)
	}

	// Without the caee, a random identifier, as every country.
	m := material(t, rtn)
	rnd := bytes.NewReader(bytes.Repeat([]byte{0xab}, 16))
	signed, err := New().Sign(m, []byte(`{"tipoDocumento":"01"}`), "application/json", signing.Options{Rand: rnd})
	if err != nil || signed.Document != (signing.Document{ID: "ABABABAB-ABAB-4BAB-ABAB-ABABABABABAB", Type: "01"}) {
		t.Errorf("without caee: %+v %v", signed.Document, err)
	}
	// An annulment without its code, too; and another tipo isn't one.
	rnd = bytes.NewReader(bytes.Repeat([]byte{0xab}, 16))
	signed, err = New().Sign(m, []byte(`{"tipo":"ANULACION","caee":"1","tipoDocumento":"01"}`), "application/json", signing.Options{Rand: rnd})
	if err != nil || signed.Document != (signing.Document{ID: "ABABABAB-ABAB-4BAB-ABAB-ABABABABABAB", Type: "ANULACION"}) {
		t.Errorf("an annulment without its code: %+v %v", signed.Document, err)
	}
	signed, err = New().Sign(m, []byte(`{"tipo":"OTRO","caee":"1","tipoDocumento":"01","codigoAnulacion":"X"}`), "application/json", signing.Options{})
	if err != nil || signed.Document != (signing.Document{ID: "1", Type: "01"}) {
		t.Errorf("another tipo: %+v %v", signed.Document, err)
	}
	// Production is "01", and an RTN with separators is the same RTN.
	if _, err := New().Sign(m, []byte(`{"ambiente":"01","emisor":{"rtn":"0801-1999-123456"}}`), "application/json", signing.Options{}); err != nil {
		t.Errorf("production: %v", err)
	}
}

func TestSignRejects(t *testing.T) {
	m := material(t, rtn)
	documents := map[string]string{
		"not JSON":             `{"caee":`,
		"an array":             `[{"caee":"1"}]`,
		"a string":             `"caee"`,
		"null":                 `null`,
		"not UTF-8":            "{\"caee\":\"\xff\"}",
		"two documents":        `{"a":1}{"b":2}`,
		"caee not a string":    `{"caee":5042026}`,
		"tipo not a string":    `{"tipoDocumento":1}`,
		"numero not a string":  `{"numero":124}`,
		"fecha not a string":   `{"fechaEmision":null}`,
		"another environment":  `{"ambiente":"02"}`,
		"ambiente as a number": `{"ambiente":0}`,
		"emisor not an object": `{"emisor":"08011999123456"}`,
		"rtn not a string":     `{"emisor":{"rtn":8011999123456}}`,
		"another issuer":       `{"emisor":{"rtn":"08011999654321"}}`,
		"kind not a string":    `{"tipo":null}`,

		"an annulment's code not a string":      `{"tipo":"ANULACION","codigoAnulacion":7}`,
		"an annulment's date not a string":      `{"tipo":"ANULACION","fechaAnulacion":20261214}`,
		"an annulment's document not an object": `{"tipo":"ANULACION","documentoAnulado":"` + caee + `"}`,
		"an annulled caee not a string":         `{"tipo":"ANULACION","documentoAnulado":{"caee":null}}`,
		"an annulment of another issuer":        `{"tipo":"ANULACION","emisor":{"rtn":"08011999654321"}}`,
		"an annulment of another environment":   `{"tipo":"ANULACION","ambiente":"02"}`,
	}
	for name, doc := range documents {
		if _, err := New().Sign(m, []byte(doc), "application/json", signing.Options{}); !errors.Is(err, signing.ErrInvalidDocument) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := New().Sign(m, []byte(factura), "application/xml", signing.Options{}); !errors.Is(err, signing.ErrUnsupportedContentType) {
		t.Errorf("XML: %v", err)
	}
	// Material without its certificate (x5c and the RTN come from it).
	if _, err := New().Sign(signing.Material{Key: m.Key}, []byte(factura), "application/json", signing.Options{}); !errors.Is(err, signing.ErrInvalidCertificate) {
		t.Errorf("without the certificate: %v", err)
	}
	if _, err := New().Sign(signing.Material{}, []byte(factura), "application/json", signing.Options{}); !errors.Is(err, signing.ErrInvalidCertificate) {
		t.Errorf("without a key: %v", err)
	}
	// The certificate of another RTN signs nothing of this issuer.
	if _, err := New().Sign(material(t, "08011999654321"), []byte(factura), "application/json", signing.Options{}); !errors.Is(err, signing.ErrInvalidDocument) {
		t.Errorf("another RTN's certificate: %v", err)
	}
}

func TestVerify(t *testing.T) {
	m := material(t, rtn)
	signed, err := New().Sign(m, []byte(factura), "application/json", signing.Options{})
	if err != nil {
		t.Fatal(err)
	}
	v, err := New().Verify(m, signed.Signature)
	if err != nil || !v.Valid || v.Document != (signing.Document{ID: caee, Type: "01"}) || string(v.Payload) != compact(t, factura) {
		t.Fatalf("verify = %+v %v", v, err)
	}
	// From what the API keeps: the material, sealed and opened.
	pem, err := signing.EncodeMaterial(m)
	if err != nil {
		t.Fatal(err)
	}
	kept, err := signing.DecodeMaterial(pem)
	if err != nil {
		t.Fatal(err)
	}
	if v, _ := New().Verify(kept, append([]byte("\n"), signed.Signature...)); !v.Valid {
		t.Error("the kept material doesn't verify it")
	}

	parts := strings.Split(string(signed.Signature), ".")
	enc := base64.RawURLEncoding.EncodeToString
	key := m.Key
	x5c := base64.StdEncoding.EncodeToString(m.Certificate.Raw)
	resign := func(header string) []byte {
		token, err := jws.Sign(key, jws.RS256, []byte(header), []byte(compact(t, factura)))
		if err != nil {
			t.Fatal(err)
		}
		return []byte(token)
	}
	// Another key with a certificate of the same RTN.
	strangerKey, _ := rsa.GenerateKey(rand.Reader, 2048)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{SerialNumber: rtn}, NotBefore: time.Now(), NotAfter: time.Now().Add(time.Hour)}
	der, _ := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &strangerKey.PublicKey, strangerKey)
	stranger, _ := x509.ParseCertificate(der)

	invalid := map[string][]byte{
		"a changed payload": []byte(parts[0] + "." + enc([]byte(strings.Replace(compact(t, factura), "345.00", "34.50", 1))) + "." + parts[2]),
		"not a JWS":         []byte("x"),
		"RS512":             resign(`{"alg":"RS512","typ":"JOSE","x5c":["` + x5c + `"]}`),
		"without x5c":       resign(`{"alg":"RS256","typ":"JOSE"}`),
		"an empty x5c":      resign(`{"alg":"RS256","x5c":[]}`),
		"x5c not base64":    resign(`{"alg":"RS256","x5c":["@@"]}`),
		"x5c not a cert":    resign(`{"alg":"RS256","x5c":["AAAA"]}`),
		"another's x5c":     resign(`{"alg":"RS256","x5c":["` + base64.StdEncoding.EncodeToString(stranger.Raw) + `"]}`),
		"crit":              resign(`{"alg":"RS256","crit":["exp"],"exp":1,"x5c":["` + x5c + `"]}`),
		"ALG":               resign(`{"ALG":"RS256","x5c":["` + x5c + `"]}`),
		"a header array":    resign(`[]`),
	}
	strangerSigned, err := jws.Sign(strangerKey, jws.RS256, []byte(`{"alg":"RS256","typ":"JOSE","x5c":["`+base64.StdEncoding.EncodeToString(stranger.Raw)+`"]}`), []byte(compact(t, factura)))
	if err != nil {
		t.Fatal(err)
	}
	// Signed by someone else, with their certificate in x5c: the
	// organization's certificate decides, not the one in the header.
	invalid["another key, its own x5c"] = []byte(strangerSigned)
	for name, sig := range invalid {
		if v, err := New().Verify(m, sig); err != nil || v.Valid {
			t.Errorf("%s: %+v %v", name, v, err)
		}
	}
	// A header without typ, or with another, still verifies.
	if v, _ := New().Verify(m, resign(`{"alg":"RS256","x5c":["`+x5c+`"]}`)); !v.Valid {
		t.Error("without typ")
	}
	// Against another organization's material.
	if v, _ := New().Verify(signing.Material{Key: strangerKey, Certificate: stranger}, signed.Signature); v.Valid {
		t.Error("verifies against another organization's certificate")
	}
}
