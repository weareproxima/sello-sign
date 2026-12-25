// Package mail sends the API's e-mail: through an SMTP server when SMTP_URL
// is set (smtp.go; in the cloud, Recado), and otherwise to the log, like the
// panel's src/lib/email.ts (the same variables, SMTP_URL and EMAIL_FROM). No
// tracking: plain text and simple HTML, nothing else.
package mail

import (
	"context"
	"errors"
	"log/slog"
)

// Message is one e-mail to one address.
type Message struct {
	To      string
	Subject string
	Text    string
	HTML    string
	// IdempotencyKey, if set, gives every attempt the same Message-ID, so
	// that who receives it can tell a repeat. The server still delivers
	// each one: not asking again is up to the caller.
	IdempotencyKey string
}

// Sender sends a message. It returns nil once the mail server accepted
// it, an error wrapping ErrRejected if it refused that message for good,
// and any other error if it may take it later.
type Sender interface {
	Send(ctx context.Context, m Message) error
}

// ErrRejected: the mail server refused the message itself (an invalid
// address, a missing field): sending it again won't change that.
var ErrRejected = errors.New("mail: rejected")

// Log writes each message to the log instead of sending it: an install
// without SMTP_URL. It always takes it.
type Log struct{}

// Send logs m.
func (Log) Send(ctx context.Context, m Message) error {
	slog.InfoContext(ctx, "e-mail not sent: SMTP_URL is not set", "to", m.To, "subject", m.Subject, "text", m.Text)
	return nil
}
