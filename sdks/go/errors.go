package sign

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
)

// Error is an error Sello Sign answered with: its status and its problem
// (RFC 9457), whose Type says which one —compare it with the Problem…
// constants— and whose Detail is written for a person, in Spanish.
type Error struct {
	StatusCode int
	Problem    ProblemDetails
	Header     http.Header
}

func (e *Error) Error() string {
	msg := fmt.Sprintf("sign: %d %s", e.StatusCode, e.Problem.Title)
	if e.Problem.Detail != "" {
		msg += ": " + e.Problem.Detail
	}
	if e.Problem.Type != "" && e.Problem.Type != "about:blank" {
		msg += " (" + e.Problem.Type + ")"
	}
	return msg
}

// IsProblem says whether err is an *Error whose problem is of typ, one of
// the Problem… constants.
func IsProblem(err error, typ string) bool {
	var e *Error
	return errors.As(err, &e) && e.Problem.Type == typ
}

func newError(res *http.Response) *Error {
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	e := &Error{StatusCode: res.StatusCode, Header: res.Header}
	if json.Unmarshal(data, &e.Problem) != nil || e.Problem.Title == "" && e.Problem.Type == "" {
		e.Problem = ProblemDetails{Title: http.StatusText(res.StatusCode), Status: res.StatusCode}
		if len(data) > 0 {
			e.Problem.Detail = string(data[:min(len(data), 500)])
		}
	}
	if e.Problem.Type == "" {
		e.Problem.Type = "about:blank"
	}
	if e.Problem.Status == 0 {
		e.Problem.Status = res.StatusCode
	}
	return e
}
