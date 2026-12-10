package mail

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net"
	netmail "net/mail"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeSMTP is an SMTP server on 127.0.0.1 that answers each command with
// its code (RCPT and the end of DATA, as set) and keeps what it was told.
type fakeSMTP struct {
	ln       net.Listener
	rcptCode string
	dataCode string

	mu       sync.Mutex
	commands []string
	auth     string
	data     string
}

func newFakeSMTP(t *testing.T) *fakeSMTP {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeSMTP{ln: ln, rcptCode: "250 2.1.5 ok", dataCode: "250 2.0.0 queued"}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serve(conn)
		}
	}()
	return f
}

func (f *fakeSMTP) url(user string) string {
	if user != "" {
		user += "@"
	}
	return "smtp://" + user + f.ln.Addr().String()
}

func (f *fakeSMTP) serve(conn net.Conn) {
	defer conn.Close()
	r := bufio.NewReader(conn)
	say := func(s string) { io.WriteString(conn, s+"\r\n") }
	say("220 fake ESMTP")
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		f.mu.Lock()
		f.commands = append(f.commands, strings.SplitN(line, " ", 2)[0])
		f.mu.Unlock()
		upper := strings.ToUpper(line)
		switch {
		case strings.HasPrefix(upper, "EHLO"):
			say("250-fake")
			say("250 AUTH PLAIN")
		case strings.HasPrefix(upper, "AUTH PLAIN "):
			f.mu.Lock()
			f.auth = line[len("AUTH PLAIN "):]
			f.mu.Unlock()
			say("235 2.7.0 ok")
		case strings.HasPrefix(upper, "MAIL FROM:"):
			f.mu.Lock()
			f.commands[len(f.commands)-1] = line
			f.mu.Unlock()
			say("250 2.1.0 ok")
		case strings.HasPrefix(upper, "RCPT TO:"):
			f.mu.Lock()
			f.commands[len(f.commands)-1] = line
			f.mu.Unlock()
			say(f.rcptCode)
		case upper == "DATA":
			say("354 go ahead")
			var b strings.Builder
			for {
				l, err := r.ReadString('\n')
				if err != nil {
					return
				}
				if l == ".\r\n" {
					break
				}
				// The transparency of RFC 5321 §4.5.2: the client doubled
				// a leading dot.
				b.WriteString(strings.TrimPrefix(l, "."))
			}
			f.mu.Lock()
			f.data = b.String()
			f.mu.Unlock()
			say(f.dataCode)
		case upper == "QUIT":
			say("221 bye")
			return
		default:
			say("502 5.5.1 unknown")
		}
	}
}

func newTestSMTP(t *testing.T, raw, from string) *SMTP {
	t.Helper()
	server, err := ParseSMTPURL(raw)
	if err != nil {
		t.Fatal(err)
	}
	s, err := NewSMTP(server, from)
	if err != nil {
		t.Fatal(err)
	}
	s.Timeout = 5 * time.Second
	return s
}

func TestParseSMTPURL(t *testing.T) {
	for raw, want := range map[string]SMTPServer{
		"smtps://no%40sign.sello.tax:p%40ss@mx.recado.email": {Host: "mx.recado.email", Port: 465, ImplicitTLS: true, Username: "no@sign.sello.tax", Password: "p@ss"},
		"smtp://127.0.0.1:1025":                              {Host: "127.0.0.1", Port: 1025},
		"smtp://mail.example.com":                            {Host: "mail.example.com", Port: 587},
	} {
		got, err := ParseSMTPURL(raw)
		if err != nil || got != want {
			t.Errorf("%s: %+v %v", raw, got, err)
		}
	}
	for _, raw := range []string{"", "https://x", "smtps://", "smtp://u:secret@host:notaport", "smtp://u:secret@host:70000"} {
		_, err := ParseSMTPURL(raw)
		if err == nil {
			t.Errorf("%q: no error", raw)
		} else if strings.Contains(err.Error(), "secret") {
			t.Errorf("%q: the error repeats the URL: %v", raw, err)
		}
	}
}

func TestSMTPSends(t *testing.T) {
	f := newFakeSMTP(t)
	s := newTestSMTP(t, f.url("avisos%40sign.example:clave"), "Sello Sign <noreply@sign.example>")
	err := s.Send(context.Background(), Message{
		To: "ana@example.com", Subject: "Su certificado vence en 7 días",
		Text: "Hola.\n.una línea con punto\nAdiós.", HTML: "<p>Hola.</p>", IdempotencyKey: "cert:1:7",
	})
	if err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if got, want := strings.Join(f.commands, "|"), "EHLO|AUTH|MAIL FROM:<noreply@sign.example>|RCPT TO:<ana@example.com>|DATA|QUIT"; got != want {
		t.Fatalf("dialog: %s", got)
	}
	if got, _ := base64.StdEncoding.DecodeString(f.auth); string(got) != "\x00avisos@sign.example\x00clave" {
		t.Fatalf("auth: %q", got)
	}
	msg, err := netmail.ReadMessage(strings.NewReader(f.data))
	if err != nil {
		t.Fatal(err)
	}
	h := msg.Header
	if h.Get("From") != `"Sello Sign" <noreply@sign.example>` || h.Get("To") != "<ana@example.com>" {
		t.Fatalf("from/to: %q %q", h.Get("From"), h.Get("To"))
	}
	if subject, _ := new(mime.WordDecoder).DecodeHeader(h.Get("Subject")); subject != "Su certificado vence en 7 días" {
		t.Fatalf("subject: %q (%q)", subject, h.Get("Subject"))
	}
	if !strings.HasSuffix(h.Get("Message-ID"), "@sign.example>") || h.Get("Date") == "" || h.Get("MIME-Version") != "1.0" {
		t.Fatalf("headers: %v", h)
	}
	// The same key gives the same Message-ID at every attempt.
	if messageID("cert:1:7", "noreply@sign.example") != h.Get("Message-ID") || messageID("other", "noreply@sign.example") == h.Get("Message-ID") {
		t.Fatal("Message-ID isn't the key's")
	}
	mediaType, params, err := mime.ParseMediaType(h.Get("Content-Type"))
	if err != nil || mediaType != "multipart/alternative" {
		t.Fatalf("content type: %q %v", h.Get("Content-Type"), err)
	}
	mr := multipart.NewReader(msg.Body, params["boundary"])
	var parts []string
	for {
		p, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(p) // quoted-printable, decoded by NextPart
		parts = append(parts, p.Header.Get("Content-Type")+"\n"+string(body))
	}
	if len(parts) != 2 ||
		parts[0] != "text/plain; charset=utf-8\nHola.\r\n.una línea con punto\r\nAdiós." ||
		parts[1] != "text/html; charset=utf-8\n<p>Hola.</p>" {
		t.Fatalf("parts: %q", parts)
	}
}

func TestSMTPTextOnlyWithoutLogin(t *testing.T) {
	f := newFakeSMTP(t)
	s := newTestSMTP(t, f.url(""), "avisos@sign.example")
	if err := s.Send(context.Background(), Message{To: "ana@example.com", Subject: "Hola", Text: "Solo texto."}); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.commands {
		if c == "AUTH" {
			t.Fatal("logged in without a user")
		}
	}
	msg, err := netmail.ReadMessage(strings.NewReader(f.data))
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(msg.Body)
	// The last line ends with CRLF, as SMTP closes the message.
	if msg.Header.Get("Content-Type") != "text/plain; charset=utf-8" || string(body) != "Solo texto.\r\n" {
		t.Fatalf("%q %q", msg.Header.Get("Content-Type"), body)
	}
}

func TestSMTPRefusals(t *testing.T) {
	for _, c := range []struct {
		rcpt, data string
		rejected   bool
	}{
		{"550 5.1.1 <ana@example.com> unknown", "", true},
		{"", "554 5.7.1 <ana@example.com> spam", true},
		{"451 4.3.0 try later", "", false},
		{"", "452 4.3.1 full", false},
	} {
		f := newFakeSMTP(t)
		if c.rcpt != "" {
			f.rcptCode = c.rcpt
		}
		if c.data != "" {
			f.dataCode = c.data
		}
		s := newTestSMTP(t, f.url("u:secret"), "avisos@sign.example")
		err := s.Send(context.Background(), Message{To: "ana@example.com", Subject: "x", Text: "x"})
		if err == nil || errors.Is(err, ErrRejected) != c.rejected {
			t.Errorf("%+v: %v", c, err)
			continue
		}
		// Only the code and the step: never the server's text, which
		// repeats the address, nor the password.
		if strings.Contains(err.Error(), "ana@") || strings.Contains(err.Error(), "secret") {
			t.Errorf("%+v: the error says too much: %v", c, err)
		}
	}
}

func TestSMTPUnreachable(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	s := newTestSMTP(t, "smtp://u:secret@"+addr, "avisos@sign.example")
	err = s.Send(context.Background(), Message{To: "ana@example.com", Subject: "x", Text: "x"})
	if err == nil || errors.Is(err, ErrRejected) || strings.Contains(err.Error(), "secret") {
		t.Fatalf("%v", err)
	}
}
