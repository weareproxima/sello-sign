package jws

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"errors"
	"strings"
	"testing"

	"proxima.la/sello/sign/internal/signing"
	"proxima.la/sello/sign/internal/signing/signingtest"
)

// The El Salvador vectors were signed by jsonwebtoken (RS512): Sign, given
// the same header and payload, writes the same bytes, and Parse and Verify
// accept them. It's the skeleton checked against an independent signer.
func TestJSONWebTokenVectors(t *testing.T) {
	key := signingtest.Material(t).Key
	for _, c := range signingtest.Load(t, "sv").Cases {
		if c.Error != "" {
			continue
		}
		t.Run(c.Name, func(t *testing.T) {
			want := strings.TrimSpace(string(c.Output(t)))
			tok, err := Parse(want)
			if err != nil {
				t.Fatal(err)
			}
			if !tok.Verify(key.Public(), RS512) {
				t.Fatal("jsonwebtoken's signature doesn't verify")
			}
			got, err := Sign(key, RS512, tok.Header, tok.Payload)
			if err != nil {
				t.Fatal(err)
			}
			if got != want {
				t.Fatalf("Sign wrote\n%s\nnot jsonwebtoken's\n%s", got, want)
			}
		})
	}
}

func TestRoundTrip(t *testing.T) {
	key := signingtest.Material(t).Key
	header := []byte(`{"alg":"RS256","typ":"JOSE"}`)
	payload := []byte(`{"caee":"504","texto":"año ñ"}`)
	token, err := Sign(key, RS256, header, payload)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != base64.RawURLEncoding.EncodeToString(header) ||
		parts[1] != base64.RawURLEncoding.EncodeToString(payload) || strings.ContainsAny(token, "=+/") {
		t.Fatalf("token = %s", token)
	}
	again, _ := Sign(key, RS256, header, payload)
	if again != token {
		t.Error("PKCS #1 v1.5 is deterministic: two tokens of the same input differ")
	}
	tok, err := Parse(" \n" + token + "\n")
	if err != nil {
		t.Fatal(err)
	}
	if string(tok.Header) != string(header) || string(tok.Payload) != string(payload) {
		t.Fatalf("parsed %q %q", tok.Header, tok.Payload)
	}
	if !tok.Verify(key.Public(), RS256) {
		t.Error("its own signature doesn't verify")
	}
	if tok.Verify(key.Public(), RS512) {
		t.Error("an RS256 signature verifies as RS512")
	}

	other, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	if tok.Verify(&other.PublicKey, RS256) {
		t.Error("verifies with another key")
	}
	ec, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if tok.Verify(&ec.PublicKey, RS256) || tok.Verify(nil, RS256) || (Token{}).Verify(key.Public(), RS256) {
		t.Error("verifies without an RSA key, or without a token")
	}

	// Any change to what was signed.
	tampered := []string{
		parts[0] + "." + base64.RawURLEncoding.EncodeToString([]byte(`{"caee":"505","texto":"año ñ"}`)) + "." + parts[2],
		base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256"}`)) + "." + parts[1] + "." + parts[2],
	}
	for _, s := range tampered {
		if tok, err := Parse(s); err != nil || tok.Verify(key.Public(), RS256) {
			t.Errorf("%s: %v, verifies", s, err)
		}
	}
}

func TestParseRejects(t *testing.T) {
	for _, s := range []string{
		"", "a.b", "a.b.c.d", "e30.e30", "e30.e30.e30=", "e30.e30.@@@", "e30.e30.e3+",
	} {
		if _, err := Parse(s); !errors.Is(err, ErrMalformed) {
			t.Errorf("%q: %v", s, err)
		}
	}
	if _, err := Parse("e30.e30."); err != nil {
		t.Errorf("an empty signature is a token (that verifies nothing): %v", err)
	}
}

func TestCheckKey(t *testing.T) {
	if err := CheckKey(signingtest.Material(t).Key, RS256); err != nil {
		t.Fatal(err)
	}
	small, err := rsa.GenerateKey(rand.Reader, 1024)
	if err != nil {
		t.Fatal(err)
	}
	ec, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	for name, err := range map[string]error{
		"nil":   CheckKey(nil, RS256),
		"ecdsa": CheckKey(ec, RS256),
		"1024":  CheckKey(small, RS512),
	} {
		if !errors.Is(err, signing.ErrInvalidCertificate) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if err := CheckKey(small, RS512); !strings.Contains(err.Error(), "RS512 needs a key of at least 2048 bits") {
		t.Errorf("message: %v", err)
	}
	if _, err := Sign(small, RS256, []byte("{}"), []byte("{}")); !errors.Is(err, signing.ErrInvalidCertificate) {
		t.Errorf("Sign with a small key: %v", err)
	}
}
