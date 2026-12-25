package mail

import (
	"context"
	"testing"
)

var message = Message{
	To: "ana@example.com", Subject: "Asunto", Text: "Texto.\n", HTML: "<p>Texto.</p>\n", IdempotencyKey: "sign-notice-abc",
}

func TestLogTakesIt(t *testing.T) {
	if err := (Log{}).Send(context.Background(), message); err != nil {
		t.Fatal(err)
	}
}
