// Package jws is the compact JWS (RFC 7515, §7.1) of the countries whose
// documents are JSON: the skeleton El Salvador's signer made by hand,
// without a library, shared with Honduras. The header and the payload go as
// the country writes them, each in base64url without padding, and the
// signature is RSASSA-PKCS1-v1_5 over "header.payload" (RFC 7518, §3.3).
// What goes in the header and the payload, and what a header must say to be
// accepted, is each country's.
package jws

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	_ "crypto/sha256" // RS256
	_ "crypto/sha512" // RS512
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"proxima.la/sello/sign/internal/signing"
)

// Algorithm is an RSASSA-PKCS1-v1_5 algorithm of RFC 7518, §3.3.
type Algorithm struct {
	// Name is what the header's "alg" says.
	Name string
	Hash crypto.Hash
}

var (
	// RS256 is RSASSA-PKCS1-v1_5 with SHA-256.
	RS256 = Algorithm{Name: "RS256", Hash: crypto.SHA256}
	// RS512 is RSASSA-PKCS1-v1_5 with SHA-512.
	RS512 = Algorithm{Name: "RS512", Hash: crypto.SHA512}
)

// MinKeyBits is the smallest RSA key these algorithms sign with: RFC 7518
// §3.3 asks for 2048 bits, and jsonwebtoken, which signed El Salvador's DTE
// in sign-old, refused a smaller one.
const MinKeyBits = 2048

// CheckKey says whether key signs with alg: an RSA key of MinKeyBits or
// more. Its error wraps signing.ErrInvalidCertificate.
func CheckKey(key crypto.Signer, alg Algorithm) error {
	var pub *rsa.PublicKey
	if key != nil {
		pub, _ = key.Public().(*rsa.PublicKey)
	}
	if pub == nil {
		return fmt.Errorf("%w: the key is not RSA", signing.ErrInvalidCertificate)
	}
	if pub.N.BitLen() < MinKeyBits {
		return fmt.Errorf("%w: %s needs a key of at least %d bits", signing.ErrInvalidCertificate, alg.Name, MinKeyBits)
	}
	return nil
}

// Sign writes the compact JWS of header and payload, signed with key.
// RSASSA-PKCS1-v1_5 is deterministic: the same key, header and payload give
// the same token.
func Sign(key crypto.Signer, alg Algorithm, header, payload []byte) (string, error) {
	if err := CheckKey(key, alg); err != nil {
		return "", err
	}
	input := encode(header) + "." + encode(payload)
	h := alg.Hash.New()
	h.Write([]byte(input))
	// With a crypto.Hash for options, an RSA key signs PKCS #1 v1.5.
	sig, err := key.Sign(rand.Reader, h.Sum(nil), alg.Hash)
	if err != nil {
		return "", err
	}
	return input + "." + encode(sig), nil
}

func encode(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// Token is a compact JWS read back: its three parts, decoded.
type Token struct {
	Header    []byte
	Payload   []byte
	Signature []byte
	// input is the first two parts as they came: what the signature covers.
	input string
}

// ErrMalformed is what Parse answers for what isn't a compact JWS.
var ErrMalformed = errors.New("jws: not a compact JWS")

// Parse reads a compact JWS, without the whitespace around it: three parts
// of base64url without padding. It checks nothing of what they say.
func Parse(s string) (Token, error) {
	parts := strings.Split(strings.TrimSpace(s), ".")
	if len(parts) != 3 {
		return Token{}, ErrMalformed
	}
	header, err1 := base64.RawURLEncoding.DecodeString(parts[0])
	payload, err2 := base64.RawURLEncoding.DecodeString(parts[1])
	sig, err3 := base64.RawURLEncoding.DecodeString(parts[2])
	if err1 != nil || err2 != nil || err3 != nil {
		return Token{}, ErrMalformed
	}
	return Token{Header: header, Payload: payload, Signature: sig, input: parts[0] + "." + parts[1]}, nil
}

// Verify says whether the token's signature is pub's, with alg. Whether
// the header names alg is the country's to check, before.
func (t Token) Verify(pub crypto.PublicKey, alg Algorithm) bool {
	key, ok := pub.(*rsa.PublicKey)
	if !ok || t.input == "" {
		return false
	}
	h := alg.Hash.New()
	h.Write([]byte(t.input))
	return rsa.VerifyPKCS1v15(key, alg.Hash, h.Sum(nil), t.Signature) == nil
}
