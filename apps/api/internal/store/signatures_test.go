package store

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestDocumentField(t *testing.T) {
	long := strings.Repeat("ñ", maxDocumentField)
	for in, want := range map[string]string{
		"":                 "",
		"DTE-01":           "DTE-01",
		"a\x00b\x00":       "ab",
		"a\xffb":           "a\uFFFDb",
		long:               long,
		long + "x":         long,
		long[:len(long)-1]: long[:len(long)-2] + "\uFFFD",
	} {
		got := documentField(in)
		if got != want || !utf8.ValidString(got) {
			t.Errorf("documentField(%q) = %q, want %q", in, got, want)
		}
	}
}
