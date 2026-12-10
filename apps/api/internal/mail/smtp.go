package mail

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	netmail "net/mail"
	"net/smtp"
	"net/textproto"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// SMTPServer is where SMTP_URL sends: smtps://user:pass@host:port, TLS
// from the start (465 by default, what a deployment uses), or
// smtp://user:pass@host:port, STARTTLS when the server offers it and plain
// otherwise (587 by default; plain is for a local Mailpit).
type SMTPServer struct {
	Host string
	Port int
	// ImplicitTLS is smtps://.
	ImplicitTLS bool
	// Username and Password log in with AUTH PLAIN; no username, no login.
	Username, Password string
}

// ParseSMTPURL reads SMTP_URL. Its error never repeats the URL: it carries
// a password.
func ParseSMTPURL(raw string) (SMTPServer, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || (u.Scheme != "smtp" && u.Scheme != "smtps") {
		return SMTPServer{}, errors.New("SMTP_URL must be smtps://user:pass@host:port or smtp://…")
	}
	s := SMTPServer{Host: u.Hostname(), Port: 587, ImplicitTLS: u.Scheme == "smtps"}
	if s.ImplicitTLS {
		s.Port = 465
	}
	if p := u.Port(); p != "" {
		if s.Port, err = strconv.Atoi(p); err != nil || s.Port < 1 || s.Port > 65535 {
			return SMTPServer{}, errors.New("SMTP_URL: the port is not a number from 1 to 65535")
		}
	}
	if u.User != nil {
		s.Username = u.User.Username()
		s.Password, _ = u.User.Password()
	}
	return s, nil
}

// SMTP sends through an SMTP server (SMTP_URL), one connection a message.
type SMTP struct {
	server SMTPServer
	from   netmail.Address
	// Timeout bounds a whole message, when ctx has no earlier deadline.
	Timeout time.Duration
	// TLS is the client's TLS configuration; nil checks the server's
	// certificate against Host. For tests.
	TLS *tls.Config
}

// NewSMTP sends to server from `from` (EMAIL_FROM, an address with or
// without a name).
func NewSMTP(server SMTPServer, from string) (*SMTP, error) {
	addr, err := netmail.ParseAddress(from)
	if err != nil {
		return nil, errors.New("mail: EMAIL_FROM is not an address")
	}
	return &SMTP{server: server, from: *addr, Timeout: 30 * time.Second}, nil
}

// Send delivers m to the server. A 5xx to the recipient or to the message
// (RCPT, DATA) is ErrRejected; anything else —the connection, the login,
// the sender, a 4xx— is an error to retry. Errors carry the server's code
// and the step, never its text, which may repeat the address.
func (s *SMTP) Send(ctx context.Context, m Message) error {
	msg, err := s.message(m, time.Now())
	if err != nil {
		return err
	}
	deadline := time.Now().Add(s.Timeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	ctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()

	addr := net.JoinHostPort(s.server.Host, strconv.Itoa(s.server.Port))
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", addr)
	if err != nil {
		return fmt.Errorf("mail: smtp: %w", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(deadline)
	if s.server.ImplicitTLS {
		tc := tls.Client(conn, s.tlsConfig())
		if err := tc.HandshakeContext(ctx); err != nil {
			return fmt.Errorf("mail: smtp: TLS: %w", err)
		}
		conn = tc
	}
	c, err := smtp.NewClient(conn, s.server.Host)
	if err != nil {
		return smtpError("the greeting", err)
	}
	defer c.Close()
	if err := c.Hello(domainOf(s.from.Address)); err != nil {
		return smtpError("EHLO", err)
	}
	if !s.server.ImplicitTLS {
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(s.tlsConfig()); err != nil {
				return smtpError("STARTTLS", err)
			}
		}
	}
	if s.server.Username != "" {
		// PlainAuth refuses to send the password unencrypted, but to
		// localhost: a plain smtp:// can only log in to a local server.
		if err := c.Auth(smtp.PlainAuth("", s.server.Username, s.server.Password, s.server.Host)); err != nil {
			return smtpError("AUTH", err)
		}
	}
	if err := c.Mail(s.from.Address); err != nil {
		return smtpError("MAIL FROM", err)
	}
	if err := c.Rcpt(m.To); err != nil {
		return rejectable("RCPT TO", err)
	}
	w, err := c.Data()
	if err != nil {
		return rejectable("DATA", err)
	}
	if _, err := w.Write(msg); err != nil {
		return smtpError("DATA", err)
	}
	if err := w.Close(); err != nil {
		return rejectable("the message", err)
	}
	// Taken: whatever QUIT answers doesn't change it.
	_ = c.Quit()
	return nil
}

func (s *SMTP) tlsConfig() *tls.Config {
	if s.TLS != nil {
		return s.TLS
	}
	return &tls.Config{ServerName: s.server.Host, MinVersion: tls.VersionTLS12}
}

// smtpError is err at step, with the server's code and not its text.
func smtpError(step string, err error) error {
	var te *textproto.Error
	if errors.As(err, &te) {
		return fmt.Errorf("mail: smtp answered %d to %s", te.Code, step)
	}
	return fmt.Errorf("mail: smtp: %s: %w", step, err)
}

// rejectable is smtpError, as ErrRejected when the server refused for good.
func rejectable(step string, err error) error {
	var te *textproto.Error
	if errors.As(err, &te) && te.Code >= 500 && te.Code < 600 {
		return fmt.Errorf("%w: smtp answered %d to %s", ErrRejected, te.Code, step)
	}
	return smtpError(step, err)
}

// message is m as RFC 5322 text: its text, and its HTML as the alternative
// when it has one, both UTF-8 in quoted-printable.
func (s *SMTP) message(m Message, now time.Time) ([]byte, error) {
	to, err := netmail.ParseAddress(m.To)
	if err != nil {
		return nil, fmt.Errorf("%w: the recipient is not an address", ErrRejected)
	}
	if strings.ContainsAny(m.Subject, "\r\n") {
		return nil, fmt.Errorf("%w: the subject has a line break", ErrRejected)
	}
	var b bytes.Buffer
	header := func(k, v string) { fmt.Fprintf(&b, "%s: %s\r\n", k, v) }
	header("From", s.from.String())
	header("To", to.String())
	header("Subject", mime.QEncoding.Encode("utf-8", m.Subject))
	header("Date", now.Format(time.RFC1123Z))
	header("Message-ID", messageID(m.IdempotencyKey, s.from.Address))
	header("MIME-Version", "1.0")
	if m.HTML == "" {
		header("Content-Type", "text/plain; charset=utf-8")
		header("Content-Transfer-Encoding", "quoted-printable")
		b.WriteString("\r\n")
		if err := writeQP(&b, m.Text); err != nil {
			return nil, err
		}
		return b.Bytes(), nil
	}
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	header("Content-Type", "multipart/alternative; boundary="+mw.Boundary())
	b.WriteString("\r\n")
	for _, part := range []struct{ kind, content string }{{"text/plain", m.Text}, {"text/html", m.HTML}} {
		w, err := mw.CreatePart(textproto.MIMEHeader{
			"Content-Type":              {part.kind + "; charset=utf-8"},
			"Content-Transfer-Encoding": {"quoted-printable"},
		})
		if err != nil {
			return nil, err
		}
		if err := writeQP(w, part.content); err != nil {
			return nil, err
		}
	}
	if err := mw.Close(); err != nil {
		return nil, err
	}
	b.Write(body.Bytes())
	return b.Bytes(), nil
}

// writeQP writes text in quoted-printable, its line breaks as CRLF.
func writeQP(w interface{ Write([]byte) (int, error) }, text string) error {
	qp := quotedprintable.NewWriter(w)
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\n", "\r\n")
	if _, err := qp.Write([]byte(text)); err != nil {
		return err
	}
	return qp.Close()
}

// messageID is a Message-ID in the sender's domain: the same for every
// attempt of one idempotency key, so a receiver can tell a repeat; random
// without one.
func messageID(key, from string) string {
	var id string
	if key != "" {
		sum := sha256.Sum256([]byte(key))
		id = hex.EncodeToString(sum[:16])
	} else {
		b := make([]byte, 16)
		_, _ = rand.Read(b)
		id = hex.EncodeToString(b)
	}
	return "<" + id + "@" + domainOf(from) + ">"
}

// domainOf is the domain of an address; localhost without one.
func domainOf(address string) string {
	if i := strings.LastIndexByte(address, '@'); i >= 0 && i < len(address)-1 {
		return address[i+1:]
	}
	return "localhost"
}
