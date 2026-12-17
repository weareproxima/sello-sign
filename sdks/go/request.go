package sign

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	mrand "math/rand/v2"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// A request as the generated services describe it.
type spec struct {
	method string
	// Its path; {workspace_id} is the request's workspace.
	path    string
	headers map[string]string
	query   url.Values
	// A JSON body.
	body any
	// A document to sign, as it is.
	document any
	// Sending it again can't make a second thing.
	retrySafe bool
}

const maxRetryAfter = 60 * time.Second

// do sends sp and decodes the answer into out: a pointer to its type, or
// nil for none.
func (c *Client) do(ctx context.Context, sp spec, out any, opts []Option) error {
	cfg := c.config(opts)
	if cfg.apiKey == "" {
		return errors.New("sign: no API key: pass WithAPIKey or set SELLO_SIGN_API_KEY (sign_test_… or sign_prod_…)")
	}

	path := strings.Replace(sp.path, "{workspace_id}", url.PathEscape(cfg.workspace), 1)
	u, err := url.Parse(cfg.baseURL + path)
	if err != nil {
		return fmt.Errorf("sign: %w", err)
	}
	if len(sp.query) > 0 {
		u.RawQuery = sp.query.Encode()
	}

	header := http.Header{}
	header.Set("X-API-Key", cfg.apiKey)
	header.Set("Accept", "application/json")
	header.Set("User-Agent", "sello-sign-sdk-go/"+Version)
	for k, v := range sp.headers {
		header.Set(k, v)
	}
	var payload []byte
	switch {
	case sp.document != nil:
		var contentType string
		if payload, contentType, err = encodeDocument(sp.document); err != nil {
			return fmt.Errorf("sign: encoding the document: %w", err)
		}
		header.Set("Content-Type", contentType)
	case sp.body != nil:
		if payload, err = json.Marshal(sp.body); err != nil {
			return fmt.Errorf("sign: encoding the body of %s %s: %w", sp.method, sp.path, err)
		}
		header.Set("Content-Type", "application/json")
	}
	for k, v := range cfg.headers {
		header[k] = v
	}

	for attempt := 0; ; attempt++ {
		res, err := c.send(ctx, cfg, sp.method, u, header, payload)
		if err != nil {
			if ctx.Err() == nil && sp.retrySafe && attempt < cfg.maxRetries {
				if err := sleep(ctx, backoff(attempt)); err != nil {
					return err
				}
				continue
			}
			return err
		}
		if res.StatusCode >= 200 && res.StatusCode < 300 {
			return decode(res, out)
		}
		apiErr := newError(res)
		if attempt < cfg.maxRetries && retryable(res.StatusCode, sp.retrySafe) {
			wait, ok := retryAfter(res.Header)
			if !ok {
				wait = backoff(attempt)
			}
			if wait <= maxRetryAfter {
				if err := sleep(ctx, wait); err != nil {
					return err
				}
				continue
			}
		}
		return apiErr
	}
}

// encodeDocument is a document's payload and its Content-Type: a string or
// bytes as they are, XML if they start with <; a json.RawMessage as it is;
// any other value, encoded.
func encodeDocument(document any) ([]byte, string, error) {
	var data []byte
	switch d := document.(type) {
	case json.RawMessage:
		return d, "application/json", nil
	case string:
		data = []byte(d)
	case []byte:
		data = d
	default:
		// As it is: without encoding/json's escapes of <, > and &.
		var b bytes.Buffer
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false)
		err := enc.Encode(d)
		return bytes.TrimSuffix(b.Bytes(), []byte("\n")), "application/json", err
	}
	text := bytes.TrimLeft(bytes.TrimPrefix(data, []byte("\xef\xbb\xbf")), " \t\r\n")
	if len(text) > 0 && text[0] == '<' {
		return data, "application/xml", nil
	}
	return data, "application/json", nil
}

func (c *Client) send(ctx context.Context, cfg *config, method string, u *url.URL, header http.Header, payload []byte) (*http.Response, error) {
	ctx, cancel := context.WithTimeout(ctx, cfg.timeout)
	var body io.Reader
	if payload != nil {
		body = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), body)
	if err != nil {
		cancel()
		return nil, fmt.Errorf("sign: %w", err)
	}
	req.Header = header.Clone()
	res, err := cfg.httpClient.Do(req)
	if err != nil {
		cancel()
		return nil, fmt.Errorf("sign: %s %s: %w", method, u.Path, err)
	}
	// The body is read before the attempt's context ends.
	data, err := io.ReadAll(res.Body)
	res.Body.Close()
	cancel()
	if err != nil {
		return nil, fmt.Errorf("sign: %s %s: %w", method, u.Path, err)
	}
	res.Body = io.NopCloser(bytes.NewReader(data))
	return res, nil
}

func decode(res *http.Response, out any) error {
	defer res.Body.Close()
	if out == nil || res.StatusCode == http.StatusNoContent {
		return nil
	}
	if err := json.NewDecoder(res.Body).Decode(out); err != nil {
		return fmt.Errorf("sign: decoding %s %s: %w", res.Request.Method, res.Request.URL.Path, err)
	}
	return nil
}

// retryable: 429 always —nothing was done—, the rest only for what's safe to
// send again.
func retryable(status int, safe bool) bool {
	if status == http.StatusTooManyRequests {
		return true
	}
	return safe && (status == http.StatusRequestTimeout || status >= 500)
}

// backoff is 0.5 s, 1 s, 2 s… up to 8 s, with jitter.
func backoff(attempt int) time.Duration {
	base := min(500*time.Millisecond<<attempt, 8*time.Second)
	return time.Duration(float64(base) * (0.75 + mrand.Float64()*0.25))
}

// retryAfter is Retry-After: seconds, or an HTTP date.
func retryAfter(h http.Header) (time.Duration, bool) {
	v := strings.TrimSpace(h.Get("Retry-After"))
	if v == "" {
		return 0, false
	}
	if s, err := strconv.Atoi(v); err == nil {
		return time.Duration(max(s, 0)) * time.Second, true
	}
	if t, err := http.ParseTime(v); err == nil {
		return max(time.Until(t), 0), true
	}
	return 0, false
}

func sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// The query's members, as the generated services set them.

func setString[T ~string](q url.Values, name string, v T) {
	if v != "" {
		q.Set(name, string(v))
	}
}

func setStrings[T ~string](q url.Values, name string, vs []T, comma bool) {
	if len(vs) == 0 {
		return
	}
	ss := make([]string, len(vs))
	for i, v := range vs {
		ss[i] = string(v)
	}
	if comma {
		q.Set(name, strings.Join(ss, ","))
		return
	}
	q[name] = ss
}

func setInt(q url.Values, name string, v int) {
	if v != 0 {
		q.Set(name, strconv.Itoa(v))
	}
}

func setBool(q url.Values, name string, v *bool) {
	if v != nil {
		q.Set(name, strconv.FormatBool(*v))
	}
}

func setTime(q url.Values, name string, v *time.Time) {
	if v != nil {
		q.Set(name, v.UTC().Format(time.RFC3339Nano))
	}
}
