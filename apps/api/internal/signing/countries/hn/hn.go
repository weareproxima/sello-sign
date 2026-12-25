// Package hn signs Honduras's documento fiscal electrónico, provisionally.
// Its norm, the Acuerdo 739-2026 of the Secretaría de Finanzas (La Gaceta
// 37,314, 2026-12-07), makes the document a JSON with its JSON Schema
// (art. 58), signed with the taxpayer's advanced electronic signature
// certified by the SAR (arts. 4 num. 46 and 35-A). The signature's format,
// the certificate and its services are left to the SAR's technological
// protocols, not published yet: until they are, Sign signs with Sello's
// provisional choices, all of them in provisional.go («provisional hasta los
// protocolos de la SAR»), and the API doesn't offer Honduras unless
// SIGN_COUNTRIES names it.
//
// Today: a compact JWS with RS256 over the whole JSON (the jws package, El
// Salvador's skeleton), with the signing certificate in the header's x5c;
// the certificate, a .p12 with its PIN (or a PEM with its key), whose
// subject's serialNumber is the organization's RTN. What it signs: the
// Factura, the Nota de crédito, the Nota de débito and the Documento
// Electrónico de Anulación, all of them by the same request.
package hn

import (
	"fmt"

	"proxima.la/sello/sign/internal/signing"
	"proxima.la/sello/sign/internal/signing/jws"
)

// New returns the country's signer.
func New() signing.Country { return country{} }

type country struct{}

func (country) Code() string { return "HN" }

// ParseCertificate reads a .p12 with its PIN, or a PEM bundle with its
// key. The tax id is the RTN of its subject's serialNumber; a certificate
// without one, or with a key that can't sign RS256, isn't kept.
func (country) ParseCertificate(u signing.Upload) (signing.Material, signing.CertificateInfo, error) {
	m, err := signing.ParseKeyAndCertificate(u)
	if err != nil {
		return signing.Material{}, signing.CertificateInfo{}, err
	}
	rtn, ok := rtnOf(m.Certificate)
	if !ok {
		return signing.Material{}, signing.CertificateInfo{}, fmt.Errorf("%w: its subject's serialNumber is not a 14-digit RTN", signing.ErrInvalidCertificate)
	}
	if err := jws.CheckKey(m.Key, algorithm); err != nil {
		return signing.Material{}, signing.CertificateInfo{}, err
	}
	info := signing.Describe(m.Certificate)
	info.TaxID = rtn
	return m, info, nil
}

// Sign signs a document as a compact JWS: the provisional header with the
// certificate, and the document as its payload. Its identifier is the
// caee, or an annulment's codigoAnulacion, or, as in every country, a
// random one when it has none.
func (country) Sign(m signing.Material, body []byte, ct string, o signing.Options) (signing.Signed, error) {
	if err := jws.CheckKey(m.Key, algorithm); err != nil {
		return signing.Signed{}, err
	}
	rtn, ok := rtnOf(m.Certificate)
	if !ok {
		// The material of an upload ParseCertificate took always has it.
		return signing.Signed{}, fmt.Errorf("%w: the signature carries the certificate, and its RTN", signing.ErrInvalidCertificate)
	}
	if ct != contentType {
		return signing.Signed{}, signing.ErrUnsupportedContentType
	}
	p, err := payload(body)
	if err != nil {
		return signing.Signed{}, fmt.Errorf("%w: %v", signing.ErrInvalidDocument, err)
	}
	md, err := readMetadata(p)
	if err == nil {
		err = md.check(rtn)
	}
	if err != nil {
		return signing.Signed{}, fmt.Errorf("%w: %v", signing.ErrInvalidDocument, err)
	}
	doc := md.document()
	if doc.ID, err = signing.DocumentIDOr(doc.ID, o); err != nil {
		return signing.Signed{}, err
	}
	token, err := jws.Sign(m.Key, algorithm, header(m.Certificate), p)
	if err != nil {
		return signing.Signed{}, err
	}
	return signing.Signed{Signature: []byte(token), ContentType: "application/jose", Document: doc}, nil
}

// Identify implements signing.Country. Also one whose other fields Sign
// refuses.
func (country) Identify(body []byte, ct string) signing.Document {
	if ct != contentType {
		return signing.Document{}
	}
	p, err := payload(body)
	if err != nil {
		return signing.Document{}
	}
	md, _ := readMetadata(p)
	return md.document()
}

// Verify checks a JWS against the organization's material: its header (the
// provisional one, with a certificate of the same key in x5c) and its
// signature with the material's public key. The certificate in x5c doesn't
// decide whose the signature is: the organization's does.
func (country) Verify(m signing.Material, signature []byte) (signing.Verification, error) {
	t, err := jws.Parse(string(signature))
	if err != nil || !headerAccepts(t.Header, m) || !t.Verify(m.PublicKey(), algorithm) {
		return signing.Verification{}, nil
	}
	v := signing.Verification{Valid: true, Payload: t.Payload}
	if md, err := readMetadata(t.Payload); err == nil {
		v.Document = md.document()
	}
	return v, nil
}
