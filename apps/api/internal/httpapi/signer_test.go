package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"slices"
	"testing"
	"time"

	"proxima.la/sello/sign/internal/cache"
	"proxima.la/sello/sign/internal/config"
	"proxima.la/sello/sign/internal/ids"
	"proxima.la/sello/sign/internal/model"
	"proxima.la/sello/sign/internal/secrets"
	"proxima.la/sello/sign/internal/signing"
	"proxima.la/sello/sign/internal/signing/countries"
	"proxima.la/sello/sign/internal/signing/signingtest"
	"proxima.la/sello/sign/internal/store"
)

func testKeyring(t *testing.T) *secrets.Keyring {
	t.Helper()
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	k, err := secrets.NewKeyring(base64.StdEncoding.EncodeToString(b))
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func TestSignerWithAFakeCountry(t *testing.T) {
	ctx := context.Background()
	keyring := testKeyring(t)
	material := cache.NewMaterial(10, time.Minute)

	var (
		cert   store.Certificate
		sealed []byte
		loads  int
	)
	load := func(_ context.Context, org string, env model.Environment) (store.Certificate, []byte, error) {
		loads++
		if sealed == nil || env != model.Test {
			return store.Certificate{}, nil, store.ErrNotFound
		}
		return cert, sealed, nil
	}
	s := NewSigner(keyring, material, testRegistry(), []string{"sv", "ZZ"}, load)
	org := store.Organization{ID: ids.New(), Country: "SV", TaxID: "0614-1"}

	if _, err := s.Sign(ctx, org, model.Test, []byte(`{"id":"1"}`), "application/json"); !errors.Is(err, ErrNoActiveCertificate) {
		t.Fatalf("without a certificate: %v", err)
	}

	country, err := s.Country("SV")
	if err != nil {
		t.Fatal(err)
	}
	m, info, err := country.ParseCertificate(signing.Upload{Data: []byte("fake:0614-1")})
	if err != nil {
		t.Fatal(err)
	}
	cert = store.Certificate{ID: ids.New(), NotAfter: &info.NotAfter}
	if sealed, err = s.Seal(cert.ID, m); err != nil {
		t.Fatal(err)
	}

	signed, err := s.Sign(ctx, org, model.Test, []byte(`{"id":"abc","type":"01"}`), "application/json")
	if err != nil {
		t.Fatal(err)
	}
	if signed.Document.ID != "abc" || signed.Document.Type != "01" {
		t.Fatalf("document = %+v", signed.Document)
	}
	if material.Len() != 1 {
		t.Fatalf("material kept: %d", material.Len())
	}
	v, err := s.Verify(ctx, org, model.Test, signed.Signature)
	if err != nil || !v.Valid {
		t.Fatalf("verify: %+v %v", v, err)
	}

	// The material is bound to its certificate's id: another row can't use it.
	other := cert
	other.ID = ids.New()
	cert = other
	if _, err := s.Sign(ctx, org, model.Test, []byte(`{"id":"1"}`), "application/json"); err == nil {
		t.Fatal("material sealed for another certificate opened")
	}

	// Expired.
	cert.ID = ids.New()
	sealed, _ = s.Seal(cert.ID, m)
	past := time.Now().Add(-time.Hour)
	cert.NotAfter = &past
	if _, err := s.Sign(ctx, org, model.Test, []byte(`{"id":"1"}`), "application/json"); !errors.Is(err, ErrCertificateExpired) {
		t.Fatalf("expired: %v", err)
	}

	// Errors of the country and its availability map to their problems.
	if _, err := s.Sign(ctx, store.Organization{Country: "CR"}, model.Test, nil, "application/json"); !errors.Is(err, ErrCountryNotEnabled) {
		t.Fatalf("CR isn't enabled: %v", err)
	}
	if _, err := s.Country("ZZ"); err != nil {
		t.Fatalf("ZZ: %v", err)
	}
	zz, _ := s.Country("ZZ")
	_, err = zz.Sign(signing.Material{}, nil, "", signing.Options{})
	if p := signingProblem(err); p == nil || p.Status != 501 || p.Type != "country-not-implemented" {
		t.Fatalf("not implemented → %+v", p)
	}
	if p := signingProblem(signing.ErrInvalidDocument); p.Status != 422 {
		t.Fatalf("invalid document → %+v", p)
	}
	if p := signingProblem(ErrCountryNotEnabled); p.Status != 409 || p.Type != "country-not-enabled" {
		t.Fatalf("country not enabled → %+v", p)
	}
}

// hnFactura is a Factura of Honduras in Sello provisional v1, cut down to
// what Sign reads.
const hnFactura = `{"version":1,"ambiente":"00","numero":"000-001-01-00000124",` +
	`"caee":"5042026121408011999123456000001010000012412345678",` +
	`"emisor":{"rtn":"08011999123456","nombre":"Empresa"},"tipoDocumento":"01",` +
	`"fechaEmision":"2026-12-14T10:30:00-06:00","resumen":{"total":"345.00"}}`

// hnAnnulment is the Documento Electrónico de Anulación of hnFactura. The
// platform asks for its signature as for any other document's.
const hnAnnulment = `{"version":1,"ambiente":"00","tipo":"ANULACION",` +
	`"codigoAnulacion":"7D0C2E5A-91B4-4F3E-8A6D-2C5B1E0F9A37","fechaAnulacion":"2026-12-14T15:45:00-06:00",` +
	`"emisor":{"rtn":"08011999123456","nombre":"Empresa"},` +
	`"documentoAnulado":{"tipoDocumento":"01","numero":"000-001-01-00000124","cai":"35A1B2-C3D4E5-F6A7B8-C9D0E1-F2A3B4-C5",` +
	`"caee":"5042026121408011999123456000001010000012412345678","fechaEmision":"2026-12-14T10:30:00-06:00"}}`

// hnCertificate is a .p12 (PIN 1234) of the RTN, as tools/devcert -hn makes
// one.
func hnCertificate(t *testing.T, rtn string) []byte {
	t.Helper()
	cert := signingtest.Issue(t, pkix.Name{CommonName: "EMPRESA DE PRUEBA", SerialNumber: rtn})
	return signingtest.PKCS12(t, cert, "1234", false)
}

// Honduras, with the real registry: it signs with Sello's provisional
// choices, but isn't offered by default; where SIGN_COUNTRIES offers it,
// the API signs and verifies its documents with the organization's .p12.
func TestHondurasSigner(t *testing.T) {
	if slices.Contains(config.DefaultCountries, "HN") {
		t.Fatal("HN is offered by default")
	}
	var (
		cert   store.Certificate
		sealed []byte
	)
	load := func(context.Context, string, model.Environment) (store.Certificate, []byte, error) {
		if sealed == nil {
			return store.Certificate{}, nil, store.ErrNotFound
		}
		return cert, sealed, nil
	}
	byDefault := NewSigner(testKeyring(t), cache.NewMaterial(10, time.Minute), countries.Registry(), config.DefaultCountries, load)
	if _, err := byDefault.Country("HN"); !errors.Is(err, ErrCountryNotEnabled) {
		t.Fatalf("HN by default: %v", err)
	}

	s := NewSigner(testKeyring(t), cache.NewMaterial(10, time.Minute), countries.Registry(), []string{"HN"}, load)
	hn, err := s.Country("hn")
	if err != nil || !signing.Implemented(hn) {
		t.Fatalf("HN isn't offered with its signer: %v", err)
	}
	org := store.Organization{ID: ids.New(), Country: "HN", TaxID: "0801-1999-123456"}
	m, info, err := hn.ParseCertificate(signing.Upload{Data: hnCertificate(t, "08011999123456"), Password: "1234"})
	if err != nil || model.TaxIDKey(info.TaxID) != model.TaxIDKey(org.TaxID) {
		t.Fatalf("certificate: %q %v", info.TaxID, err)
	}
	if _, _, err := hn.ParseCertificate(signing.Upload{Data: hnCertificate(t, "08011999123456"), Password: "4321"}); signingProblem(err) == nil || signingProblem(err).Type != "invalid-certificate" {
		t.Fatalf("wrong PIN: %v", err)
	}
	cert = store.Certificate{ID: ids.New(), NotAfter: &info.NotAfter}
	if sealed, err = s.Seal(cert.ID, m); err != nil {
		t.Fatal(err)
	}

	signed, err := s.Sign(context.Background(), org, model.Test, []byte(hnFactura), "application/json")
	if err != nil {
		t.Fatal(err)
	}
	if signed.Document != (signing.Document{ID: "5042026121408011999123456000001010000012412345678", Type: "01"}) {
		t.Fatalf("document = %+v", signed.Document)
	}
	v, err := s.Verify(context.Background(), org, model.Test, signed.Signature)
	if err != nil || !v.Valid || string(v.Payload) != hnFactura || v.Document != signed.Document {
		t.Fatalf("verify: %+v %v", v, err)
	}
	annulment, err := s.Sign(context.Background(), org, model.Test, []byte(hnAnnulment), "application/json")
	if err != nil || annulment.Document != (signing.Document{ID: "7D0C2E5A-91B4-4F3E-8A6D-2C5B1E0F9A37", Type: "ANULACION"}) {
		t.Fatalf("annulment = %+v %v", annulment.Document, err)
	}
	if v, err := s.Verify(context.Background(), org, model.Test, annulment.Signature); err != nil || !v.Valid || string(v.Payload) != hnAnnulment || v.Document != annulment.Document {
		t.Fatalf("verify the annulment: %+v %v", v, err)
	}
	if v, err := s.Verify(context.Background(), org, model.Test, []byte("x.y.z")); err != nil || v.Valid {
		t.Fatalf("verify garbage: %+v %v", v, err)
	}
	_, err = s.Sign(context.Background(), org, model.Test, []byte(`{"ambiente":"02"}`), "application/json")
	if p := signingProblem(err); p == nil || p.Status != 422 || p.Type != "invalid-document" {
		t.Fatalf("another environment: %v → %+v", err, p)
	}
	_, err = s.Sign(context.Background(), org, model.Test, []byte(`<a/>`), "application/xml")
	if p := signingProblem(err); p == nil || p.Status != 415 {
		t.Fatalf("XML: %v → %+v", err, p)
	}
}
