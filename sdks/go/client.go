package sign

import (
	"net/http"
	"os"
	"strings"
	"time"
)

// Version is this SDK's.
const Version = "0.1.0"

// DefaultBaseURL is Sello Sign's cloud.
const DefaultBaseURL = "https://api.sign.sello.tax"

// Self is the workspace of the key: the one a client reads unless
// WithWorkspace names another.
const Self = "self"

// Client calls Sello Sign. Its fields are Sello Sign's resources; it's safe
// to use from several goroutines.
type Client struct {
	resources
	opts []Option
}

// NewClient is a client with opts, which every request takes before its
// own. Without WithAPIKey it reads SELLO_SIGN_API_KEY, and without
// WithBaseURL, SELLO_SIGN_BASE_URL or DefaultBaseURL.
func NewClient(opts ...Option) *Client {
	c := &Client{}
	if k := os.Getenv("SELLO_SIGN_API_KEY"); k != "" {
		c.opts = append(c.opts, WithAPIKey(k))
	}
	if u := os.Getenv("SELLO_SIGN_BASE_URL"); u != "" {
		c.opts = append(c.opts, WithBaseURL(u))
	}
	c.opts = append(c.opts, opts...)
	c.resources.init(c)
	return c
}

// Environment is the environment of the client's key, by its prefix:
// EnvironmentTest or EnvironmentProd; empty for a key of another form.
func (c *Client) Environment() Environment {
	return EnvironmentOf(c.config(nil).apiKey)
}

// EnvironmentOf is the environment of an API key, by its prefix.
func EnvironmentOf(apiKey string) Environment {
	switch {
	case strings.HasPrefix(apiKey, "sign_test_"):
		return EnvironmentTest
	case strings.HasPrefix(apiKey, "sign_prod_"):
		return EnvironmentProd
	}
	return ""
}

// An Option shapes the client, or one request.
type Option func(*config)

type config struct {
	apiKey     string
	baseURL    string
	workspace  string
	httpClient *http.Client
	timeout    time.Duration
	maxRetries int
	headers    http.Header
}

func (c *Client) config(opts []Option) *config {
	cfg := &config{
		baseURL:    DefaultBaseURL,
		workspace:  Self,
		httpClient: http.DefaultClient,
		timeout:    60 * time.Second,
		maxRetries: 2,
		headers:    http.Header{},
	}
	for _, o := range c.opts {
		o(cfg)
	}
	for _, o := range opts {
		o(cfg)
	}
	cfg.baseURL = strings.TrimRight(cfg.baseURL, "/")
	return cfg
}

// WithAPIKey is Sello Sign's API key: sign_test_… or sign_prod_….
func WithAPIKey(key string) Option { return func(c *config) { c.apiKey = key } }

// WithBaseURL is Sello Sign's URL —your own installation's, if you run
// one—: DefaultBaseURL by default. An empty one changes nothing. A key is of
// the installation that made it, so a request to another installation takes
// its own WithAPIKey too.
func WithBaseURL(url string) Option {
	return func(c *config) {
		if url != "" {
			c.baseURL = url
		}
	}
}

// WithWorkspace is the workspace whose organizations, keys and signatures
// the operations read: Self, the key's, by default.
func WithWorkspace(id string) Option { return func(c *config) { c.workspace = id } }

// WithHTTPClient is the http.Client requests go through.
func WithHTTPClient(h *http.Client) Option { return func(c *config) { c.httpClient = h } }

// WithTimeout bounds each attempt of a request: 60 seconds by default.
func WithTimeout(d time.Duration) Option { return func(c *config) { c.timeout = d } }

// WithMaxRetries is how many times a failed request is tried again: 2 by
// default. A 429 always is; a 5xx and a lost connection, only where sending
// it again can't make a second thing.
func WithMaxRetries(n int) Option { return func(c *config) { c.maxRetries = n } }

// WithHeader adds a header to the requests.
func WithHeader(key, value string) Option {
	return func(c *config) { c.headers.Set(key, value) }
}

// String is a pointer to v, for the optional members that take one.
func String(v string) *string { return &v }

// Int is a pointer to v.
func Int(v int) *int { return &v }

// Bool is a pointer to v.
func Bool(v bool) *bool { return &v }

// Time is a pointer to v.
func Time(v time.Time) *time.Time { return &v }
