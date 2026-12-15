package hn

// =====================================================================
// PROVISIONAL HASTA LOS PROTOCOLOS DE LA SAR
// =====================================================================
//
// The SAR hasn't published the technological protocols of art. 58 of the
// Acuerdo 739-2026, which fix the document, the signature's format and the
// certificate. Until it does, Honduras is signed with Sello's own choices
// ("Sello provisional v1", decided on 2026-12-14: «Lo provisional de las
// fases 4 y 5» and «de la fase 6» of ../sello/docs/honduras-plan.md), only
// in a test environment and against a fake tax authority. Every one of them is in
// this file, and only here: replacing them with the SAR's is a change to
// this file, not a search. Each one is «provisional hasta los protocolos
// de la SAR».

import (
	"bytes"
	"crypto"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"unicode/utf8"

	"proxima.la/sello/sign/internal/signing"
	"proxima.la/sello/sign/internal/signing/jws"
)

// Provisional: the document is a flat JSON object (Sello provisional v1),
// sent as application/json; no XML.
const contentType = "application/json"

// Provisional: a compact JWS with RS256 over the whole document.
var algorithm = jws.RS256

// Provisional: the JOSE header, exactly
// {"alg":"RS256","typ":"JOSE","x5c":["<the signing certificate's DER in base64>"]}:
// the certificate goes in the signature (RFC 7515 §4.1.6, standard base64,
// only the signer's), so a verifier needs nothing else.
func header(cert *x509.Certificate) []byte {
	return []byte(`{"alg":"` + algorithm.Name + `","typ":"JOSE","x5c":["` + base64.StdEncoding.EncodeToString(cert.Raw) + `"]}`)
}

// Provisional: what a header must say for Verify to accept it: alg RS256,
// no crit (nothing of this format is critical), and in x5c, first, a
// certificate with the organization's public key. typ isn't checked.
func headerAccepts(h []byte, m signing.Material) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(h, &fields) != nil || fields == nil {
		return false
	}
	var alg string
	if json.Unmarshal(fields["alg"], &alg) != nil || alg != algorithm.Name {
		return false
	}
	if _, crit := fields["crit"]; crit {
		return false
	}
	var chain []string
	if json.Unmarshal(fields["x5c"], &chain) != nil || len(chain) == 0 {
		return false
	}
	der, err := base64.StdEncoding.DecodeString(chain[0])
	if err != nil {
		return false
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return false
	}
	pub, ok := m.PublicKey().(interface{ Equal(crypto.PublicKey) bool })
	return ok && pub.Equal(cert.PublicKey)
}

// Provisional: what is signed is the whole document without its
// insignificant whitespace (json.Compact): its keys in their order, and its
// strings and numbers byte for byte as they came. A UTF-8 byte order mark
// before it is dropped.
func payload(body []byte) ([]byte, error) {
	body = bytes.TrimPrefix(body, []byte("\xef\xbb\xbf"))
	if !utf8.Valid(body) {
		return nil, errors.New("the body is not UTF-8")
	}
	if !json.Valid(body) {
		return nil, errors.New("the body is not JSON")
	}
	if t := bytes.TrimLeft(body, " \t\r\n"); len(t) == 0 || t[0] != '{' {
		return nil, errors.New("the document is not a JSON object")
	}
	var b bytes.Buffer
	if err := json.Compact(&b, body); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

// Provisional: the certificate is the organization's when its subject's
// serialNumber is exactly its RTN, 14 digits and nothing else. The API
// compares that RTN with the organization's tax id.
var rtnPattern = regexp.MustCompile(`^[0-9]{14}$`)

func rtnOf(cert *x509.Certificate) (string, bool) {
	if cert == nil {
		return "", false
	}
	serials := signing.SubjectValues(cert.Subject, signing.OIDSerialNumber)
	if len(serials) != 1 || !rtnPattern.MatchString(serials[0]) {
		return "", false
	}
	return serials[0], true
}

// Provisional: the document's environment, "00" test and "01" production,
// as in El Salvador.
var environments = map[string]bool{"00": true, "01": true}

// Provisional: the tipo that tells the Documento Electrónico de Anulación
// (art. 41) from the numbered documents, which don't carry one. Nothing else
// does: it's asked for like any other document, and has no number, CAI, CAEE
// nor tipoDocumento of its own (those of documentoAnulado are the annulled
// document's).
const annulment = "ANULACION"

// metadata is what Sign reads of a document, at the provisional paths of
// Sello provisional v1: of a numbered one (the Factura, the Nota de crédito
// and the Nota de débito, which share their shape) or of an annulment, the
// one whose Kind is annulment. Its identifier —caee or codigoAnulacion— and
// its type —tipoDocumento or tipo— are document_id and document_type, what
// Sign answers and logs of every country; the rest is checked when it's
// there.
type metadata struct {
	Kind        string // tipo: "ANULACION", or empty in a numbered document
	IssuerRTN   string // emisor.rtn
	IssuedAt    string // fechaEmision or fechaAnulacion: RFC 3339 with its zone
	Environment string // ambiente

	// A numbered document's.
	CAEE   string // caee: the 49-digit CAEE
	Number string // numero: 000-001-01-00000124
	Type   string // tipoDocumento: "01", Factura; "06", Nota de crédito; "07", Nota de débito

	// An annulment's.
	AnnulmentCode string // codigoAnulacion: an upper-case UUID
	AnnulledCAEE  string // documentoAnulado.caee

	hasIssuerRTN, hasEnvironment bool
}

// readMetadata reads them from a JSON object. A field that's there and
// isn't a string, or an emisor or a documentoAnulado that isn't an object,
// is an error; one that's missing is empty.
func readMetadata(doc []byte) (metadata, error) {
	var md metadata
	var root map[string]json.RawMessage
	if json.Unmarshal(doc, &root) != nil || root == nil {
		return md, errors.New("the document is not a JSON object")
	}
	var errs []error
	str := func(fields map[string]json.RawMessage, key, path string, dst *string) bool {
		raw, ok := fields[key]
		// Also null, which json.Unmarshal would leave as "".
		if ok && (!bytes.HasPrefix(bytes.TrimSpace(raw), []byte(`"`)) || json.Unmarshal(raw, dst) != nil) {
			errs = append(errs, fmt.Errorf("%s is not a string", path))
		}
		return ok
	}
	obj := func(key string) map[string]json.RawMessage {
		raw, ok := root[key]
		if !ok {
			return nil
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil || fields == nil {
			errs = append(errs, fmt.Errorf("%s is not an object", key))
		}
		return fields
	}
	str(root, "tipo", "tipo", &md.Kind)
	if md.Kind == annulment {
		str(root, "codigoAnulacion", "codigoAnulacion", &md.AnnulmentCode)
		str(root, "fechaAnulacion", "fechaAnulacion", &md.IssuedAt)
		str(obj("documentoAnulado"), "caee", "documentoAnulado.caee", &md.AnnulledCAEE)
	} else {
		str(root, "caee", "caee", &md.CAEE)
		str(root, "numero", "numero", &md.Number)
		str(root, "tipoDocumento", "tipoDocumento", &md.Type)
		str(root, "fechaEmision", "fechaEmision", &md.IssuedAt)
	}
	md.hasEnvironment = str(root, "ambiente", "ambiente", &md.Environment)
	md.hasIssuerRTN = str(obj("emisor"), "rtn", "emisor.rtn", &md.IssuerRTN)
	return md, errors.Join(errs...)
}

// check is what a document must say to be signed with the certificate of
// rtn: an environment of environments, and its issuer's RTN (digits only,
// separators aside) that of the certificate, when it names them.
func (md metadata) check(rtn string) error {
	if md.hasEnvironment && !environments[md.Environment] {
		return fmt.Errorf("ambiente is %q, not \"00\" or \"01\"", md.Environment)
	}
	if md.hasIssuerRTN && signing.Digits(md.IssuerRTN) != rtn {
		return errors.New("emisor.rtn is not the certificate's RTN")
	}
	return nil
}

// document is what Sign answers and logs of it.
func (md metadata) document() signing.Document {
	if md.Kind == annulment {
		return signing.Document{ID: md.AnnulmentCode, Type: md.Kind}
	}
	return signing.Document{ID: md.CAEE, Type: md.Type}
}
