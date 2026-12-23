package sign

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

const testKey = "sign_test_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"
const testOrg = "0193a0b1-0000-7000-8000-00000000000a"

type received struct {
	method, path string
	query        map[string][]string
	header       http.Header
	body         string
}

type answer struct {
	status  int
	json    any
	body    string
	headers map[string]string
}

// fakeSign answers each route with its answers, in order; the last one
// repeats.
type fakeSign struct {
	*httptest.Server
	mu       sync.Mutex
	received []received
	routes   map[string][]answer
}

func newSign(t *testing.T) (*fakeSign, *Client) {
	p := &fakeSign{routes: map[string][]answer{}}
	p.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		p.mu.Lock()
		p.received = append(p.received, received{r.Method, r.URL.EscapedPath(), r.URL.Query(), r.Header.Clone(), string(body)})
		key := r.Method + " " + r.URL.EscapedPath()
		answers := p.routes[key]
		var a answer
		switch {
		case len(answers) == 0:
			a = answer{status: 404, json: problem(404, ProblemNotFound)}
		case len(answers) == 1:
			a = answers[0]
		default:
			a, p.routes[key] = answers[0], answers[1:]
		}
		p.mu.Unlock()
		for k, v := range a.headers {
			w.Header().Set(k, v)
		}
		status := a.status
		if status == 0 {
			status = 200
		}
		if a.json != nil {
			ct := "application/json"
			if status >= 400 {
				ct = "application/problem+json"
			}
			w.Header().Set("Content-Type", ct)
			w.WriteHeader(status)
			json.NewEncoder(w).Encode(a.json)
			return
		}
		w.WriteHeader(status)
		io.WriteString(w, a.body)
	}))
	t.Cleanup(p.Close)
	return p, NewClient(WithAPIKey(testKey), WithBaseURL(p.URL))
}

func (p *fakeSign) on(method, path string, answers ...answer) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.routes[method+" "+path] = answers
}

func (p *fakeSign) all() []received {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]received(nil), p.received...)
}

var testSigned = map[string]any{"signature": "eyJhbGciOiJSUzUxMiJ9.e30.c2ln", "document_id": "D", "document_type": "01"}

func testOrganization(id string) map[string]any {
	return map[string]any{
		"id": id, "workspace_id": "0193a0b1-0000-7000-8000-000000000001", "name": "Ejemplo, S.A. de C.V.",
		"tax_id": "06140101011011", "country": "SV", "contact_email": nil, "relation": "owned",
		"sello_workspace_id": nil, "delegation": nil, "certificates": map[string]any{"test": nil, "prod": nil},
		"created_at": "2026-12-17T15:04:05Z",
	}
}

func problem(status int, typ string) map[string]any {
	return map[string]any{"type": typ, "title": http.StatusText(status), "status": status}
}

func TestTheClientSendsTheKeyAndSaysItsEnvironment(t *testing.T) {
	p, c := newSign(t)
	p.on("GET", "/workspaces/self", answer{json: map[string]any{"id": "W", "role": nil}})
	w, err := c.Workspaces.Retrieve(context.Background(), WithHeader("X-Trace", "t-1"))
	if err != nil {
		t.Fatal(err)
	}
	if !w.Role.IsNull() {
		t.Errorf("role = %+v, want null", w.Role)
	}
	r := p.all()[0]
	if r.header.Get("X-API-Key") != testKey || r.header.Get("Authorization") != "" {
		t.Errorf("key: %q, authorization: %q", r.header.Get("X-API-Key"), r.header.Get("Authorization"))
	}
	if !strings.HasPrefix(r.header.Get("User-Agent"), "sello-sign-sdk-go/") || r.header.Get("X-Trace") != "t-1" {
		t.Errorf("headers: %v", r.header)
	}
	if c.Environment() != EnvironmentTest || EnvironmentOf("sign_prod_x") != EnvironmentProd || EnvironmentOf("x") != "" {
		t.Error("environment by prefix")
	}
}

func TestTheClientReadsItsKeyAndURLFromTheEnvironment(t *testing.T) {
	p, _ := newSign(t)
	t.Setenv("SELLO_SIGN_API_KEY", "sign_prod_env")
	t.Setenv("SELLO_SIGN_BASE_URL", p.URL+"/")
	p.on("GET", "/workspaces/self", answer{json: map[string]any{"id": "W"}})
	if _, err := NewClient().Workspaces.Retrieve(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := p.all()[0].header.Get("X-API-Key"); got != "sign_prod_env" {
		t.Errorf("key = %q", got)
	}
	t.Setenv("SELLO_SIGN_API_KEY", "")
	if _, err := NewClient().Workspaces.Retrieve(context.Background()); err == nil || !strings.Contains(err.Error(), "SELLO_SIGN_API_KEY") {
		t.Errorf("without a key: %v", err)
	}
}

func TestTheWorkspaceIsTheKeysUnlessItsGivenAnother(t *testing.T) {
	p, c := newSign(t)
	for _, w := range []string{"self", "W2", "W3"} {
		p.on("GET", "/workspaces/"+w+"/organizations/"+testOrg, answer{json: testOrganization(testOrg)})
	}
	ctx := context.Background()
	if _, err := c.Organizations.Retrieve(ctx, testOrg); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Organizations.Retrieve(ctx, testOrg, WithWorkspace("W2")); err != nil {
		t.Fatal(err)
	}
	other := NewClient(WithAPIKey(testKey), WithBaseURL(p.URL), WithWorkspace("W3"))
	if _, err := other.Organizations.Retrieve(ctx, testOrg); err != nil {
		t.Fatal(err)
	}
	var paths []string
	for _, r := range p.all() {
		paths = append(paths, strings.Split(r.path, "/")[2])
	}
	if strings.Join(paths, ",") != "self,W2,W3" {
		t.Errorf("workspaces = %v", paths)
	}
}

func TestARequestsOwnURLAndKeyAreOnlyForThatRequest(t *testing.T) {
	const otherKey = "sign_prod_9876543210abcdefghijklmnopqrstuvwxyzABCDEFG"
	p, c := newSign(t)
	other, _ := newSign(t)
	keys := func(s *fakeSign) string {
		var ks []string
		for _, r := range s.all() {
			ks = append(ks, r.header.Get("X-API-Key"))
		}
		return strings.Join(ks, ",")
	}
	ctx := context.Background()
	sign := func(opts ...Option) {
		t.Helper()
		if _, err := c.Signatures.Sign(ctx, testOrg, map[string]any{}, opts...); err != nil {
			t.Fatal(err)
		}
	}
	p.on("POST", "/signatures", answer{json: testSigned})
	other.on("POST", "/signatures", answer{json: testSigned})
	sign(WithBaseURL(other.URL+"/"), WithAPIKey(otherKey))
	if keys(p) != "" || keys(other) != otherKey {
		t.Errorf("the client's: %q, the request's: %q", keys(p), keys(other))
	}
	sign()
	// The same installation at another address: the client's key.
	sign(WithBaseURL(other.URL))
	if keys(p) != testKey || keys(other) != otherKey+","+testKey {
		t.Errorf("the client's: %q, the request's: %q", keys(p), keys(other))
	}

	// Every page of a list.
	other.on("GET", "/workspaces/self/organizations",
		answer{json: map[string]any{"items": []any{testOrganization("A")}, "next_cursor": "c2"}},
		answer{json: map[string]any{"items": []any{testOrganization("B")}, "next_cursor": nil}},
	)
	n := 0
	for _, err := range c.Organizations.ListAutoPaging(ctx, nil, WithBaseURL(other.URL), WithAPIKey(otherKey)) {
		if err != nil {
			t.Fatal(err)
		}
		n++
	}
	if n != 2 || !strings.HasSuffix(keys(other), otherKey+","+otherKey) || keys(p) != testKey {
		t.Errorf("%d organizations; the client's: %q, the request's: %q", n, keys(p), keys(other))
	}
}

func TestAnEmptyURLIsNoneAndAnEmptyKeyAnError(t *testing.T) {
	p, c := newSign(t)
	other, _ := newSign(t)
	p.on("GET", "/workspaces/self", answer{json: map[string]any{"id": "W"}})
	ctx := context.Background()
	if _, err := c.Workspaces.Retrieve(ctx, WithBaseURL("")); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SELLO_SIGN_BASE_URL", p.URL)
	if _, err := NewClient(WithAPIKey(testKey), WithBaseURL("")).Workspaces.Retrieve(ctx); err != nil {
		t.Fatal(err)
	}
	if n := len(p.all()); n != 2 {
		t.Errorf("%d requests", n)
	}
	if _, err := c.Workspaces.Retrieve(ctx, WithBaseURL(other.URL), WithAPIKey("")); err == nil || !strings.Contains(err.Error(), "no API key") {
		t.Errorf("err = %v", err)
	}
	if n := len(other.all()); n != 0 {
		t.Errorf("%d requests with no key", n)
	}
	t.Setenv("SELLO_SIGN_BASE_URL", "")
	if got := NewClient().config(nil).baseURL; got != DefaultBaseURL {
		t.Errorf("without a URL: %q", got)
	}
}

func TestAnErrorSaysWhichSignDidntAnswer(t *testing.T) {
	_, c := newSign(t)
	other, _ := newSign(t)
	other.Close()
	_, err := c.Signatures.Sign(context.Background(), testOrg, map[string]any{}, WithBaseURL(other.URL))
	var e *url.Error
	if !errors.As(err, &e) || !strings.Contains(err.Error(), other.URL+"/signatures") {
		t.Errorf("err = %v", err)
	}
}

func TestSigningAJSONDocumentWithItsOrganization(t *testing.T) {
	p, c := newSign(t)
	p.on("POST", "/signatures", answer{json: testSigned})
	type dte struct {
		Identificacion map[string]int `json:"identificacion"`
		Emisor         map[string]any `json:"emisor"`
	}
	signed, err := c.Signatures.Sign(context.Background(), "0614-010101-101-1", dte{map[string]int{"version": 1}, map[string]any{"nit": "x", "nombre": "Pérez & Cía"}})
	if err != nil {
		t.Fatal(err)
	}
	if signed.Signature != testSigned["signature"] || signed.DocumentType != "01" {
		t.Errorf("signed = %+v", signed)
	}
	r := p.all()[0]
	if r.header.Get("X-Organization-Id") != "0614-010101-101-1" || r.header.Get("Content-Type") != "application/json" {
		t.Errorf("headers: %v", r.header)
	}
	if r.body != `{"identificacion":{"version":1},"emisor":{"nit":"x","nombre":"Pérez & Cía"}}` {
		t.Errorf("body = %s", r.body)
	}
}

func TestSigningATextAsItIs(t *testing.T) {
	p, c := newSign(t)
	p.on("POST", "/signatures", answer{json: testSigned})
	ctx := context.Background()
	xml := "\n<?xml version=\"1.0\"?><FacturaElectronica/>"
	cases := []struct {
		document any
		body, ct string
	}{
		{xml, xml, "application/xml"},
		{`{"b":1,  "a":2}`, `{"b":1,  "a":2}`, "application/json"},
		{[]byte("\xef\xbb\xbf <x/>"), "\xef\xbb\xbf <x/>", "application/xml"},
		{json.RawMessage(`{"z":0}`), `{"z":0}`, "application/json"},
	}
	for _, tc := range cases {
		if _, err := c.Signatures.Sign(ctx, testOrg, tc.document); err != nil {
			t.Fatal(err)
		}
	}
	for i, r := range p.all() {
		if r.body != cases[i].body || r.header.Get("Content-Type") != cases[i].ct {
			t.Errorf("%d: %q as %s", i, r.body, r.header.Get("Content-Type"))
		}
	}
}

func TestSigningIsntSentAgainAfterA500ButIsAfterA429(t *testing.T) {
	p, c := newSign(t)
	ctx := context.Background()
	p.on("POST", "/signatures", answer{status: 500, json: problem(500, ProblemInternal)})
	if _, err := c.Signatures.Sign(ctx, testOrg, map[string]any{}); !IsProblem(err, ProblemInternal) {
		t.Fatalf("err = %v", err)
	}
	if n := len(p.all()); n != 1 {
		t.Fatalf("%d requests", n)
	}
	limited := problem(429, ProblemRateLimited)
	limited["applies_to"], limited["limit"] = "api_key", 60
	p.on("POST", "/signatures", answer{status: 429, json: limited, headers: map[string]string{"Retry-After": "0"}}, answer{json: testSigned})
	if _, err := c.Signatures.Sign(ctx, testOrg, map[string]any{}); err != nil {
		t.Fatal(err)
	}
	if n := len(p.all()); n != 3 {
		t.Errorf("%d requests", n)
	}
}

func TestVerifyingASignature(t *testing.T) {
	p, c := newSign(t)
	p.on("POST", "/verifications", answer{json: map[string]any{"valid": true, "document": "{}", "document_id": "D", "document_type": "01"}})
	v, err := c.Verifications.Verify(context.Background(), testOrg, VerificationInput{Signature: "jws"})
	if err != nil {
		t.Fatal(err)
	}
	if doc, ok := v.Document.Get(); !v.Valid || !ok || doc != "{}" {
		t.Errorf("verification = %+v", v)
	}
	r := p.all()[0]
	if r.header.Get("X-Organization-Id") != testOrg || r.body != `{"signature":"jws"}` {
		t.Errorf("%v %s", r.header, r.body)
	}
}

func TestAProblemWithItsTypeAndMembers(t *testing.T) {
	p, c := newSign(t)
	invalid := problem(422, ProblemInvalidDocument)
	invalid["detail"] = "El documento no es un DTE."
	p.on("POST", "/signatures", answer{status: 422, json: invalid})
	_, err := c.Signatures.Sign(context.Background(), testOrg, map[string]any{})
	var e *Error
	if !errors.As(err, &e) {
		t.Fatalf("err = %v", err)
	}
	if e.StatusCode != 422 || e.Problem.Type != "invalid-document" || e.Problem.Detail != "El documento no es un DTE." {
		t.Errorf("error = %+v", e)
	}
	if !strings.Contains(err.Error(), "invalid-document") {
		t.Errorf("message = %s", err)
	}
}

func TestTheMonthsLimitIsntWaitedFor(t *testing.T) {
	p, c := newSign(t)
	monthly := problem(429, ProblemMonthlyLimitReached)
	monthly["environment"], monthly["limit"], monthly["resets_at"] = "test", 1000, "2027-01-01T00:00:00Z"
	p.on("POST", "/signatures", answer{status: 429, json: monthly, headers: map[string]string{"Retry-After": "1209600"}})
	_, err := c.Signatures.Sign(context.Background(), testOrg, map[string]any{})
	var e *Error
	if !errors.As(err, &e) || e.Problem.ResetsAt == nil || e.Problem.ResetsAt.Year() != 2027 || e.Problem.Environment != EnvironmentTest {
		t.Fatalf("err = %v", err)
	}
	if n := len(p.all()); n != 1 {
		t.Errorf("%d requests", n)
	}
}

func TestA409AndA401AreNeverRetried(t *testing.T) {
	p, c := newSign(t)
	ctx := context.Background()
	p.on("DELETE", "/workspaces/self/organizations/"+testOrg, answer{status: 409, json: problem(409, ProblemOrganizationHasDelegations)})
	if err := c.Organizations.Delete(ctx, testOrg); !IsProblem(err, ProblemOrganizationHasDelegations) {
		t.Errorf("err = %v", err)
	}
	p.on("GET", "/workspaces/self/api-keys", answer{status: 401, json: problem(401, ProblemUnauthorized)})
	if _, err := c.APIKeys.List(ctx, nil); !IsProblem(err, ProblemUnauthorized) {
		t.Errorf("err = %v", err)
	}
	if n := len(p.all()); n != 2 {
		t.Errorf("%d requests", n)
	}
}

func TestA503IsRetriedWhereItsSafe(t *testing.T) {
	p, c := newSign(t)
	ctx := context.Background()
	down := answer{status: 503, json: problem(503, ProblemUnavailable)}
	p.on("POST", "/workspaces/self/api-keys", down)
	if _, err := c.APIKeys.Create(ctx, APIKeyInput{Name: "ci", Environment: EnvironmentTest, Scopes: []Scope{ScopeSign}}); !IsProblem(err, ProblemUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if n := len(p.all()); n != 1 {
		t.Fatalf("%d requests", n)
	}
	p.on("GET", "/workspaces/self", down)
	if _, err := c.Workspaces.Retrieve(ctx, WithMaxRetries(1)); err == nil {
		t.Fatal("no error")
	}
	if n := len(p.all()); n != 3 {
		t.Fatalf("%d requests", n)
	}
	// Creating an organization answers the one there is: it's retried.
	p.on("POST", "/workspaces/self/organizations", down, answer{status: 201, json: testOrganization(testOrg)})
	o, err := c.Organizations.Create(ctx, OrganizationInput{Name: "Ejemplo", TaxID: "06140101011011", Country: "SV"})
	if err != nil || o.ID != testOrg {
		t.Fatalf("%+v, %v", o, err)
	}
}

func TestAnAnswerThatIsntAProblem(t *testing.T) {
	p, c := newSign(t)
	p.on("GET", "/workspaces/self", answer{status: 502, body: "<html>bad gateway</html>"})
	_, err := c.Workspaces.Retrieve(context.Background(), WithMaxRetries(0))
	var e *Error
	if !errors.As(err, &e) || e.StatusCode != 502 || e.Problem.Type != "about:blank" || !strings.Contains(e.Problem.Detail, "bad gateway") {
		t.Fatalf("err = %v", err)
	}
}

func TestEveryPage(t *testing.T) {
	p, c := newSign(t)
	p.on("GET", "/workspaces/self/organizations",
		answer{json: map[string]any{"items": []any{testOrganization("A"), testOrganization("B")}, "next_cursor": "c2"}},
		answer{json: map[string]any{"items": []any{testOrganization("C")}, "next_cursor": nil}},
	)
	var ids []string
	for o, err := range c.Organizations.ListAutoPaging(context.Background(), &OrganizationsListParams{Relation: OrganizationsListRelationOwned, Limit: 2}) {
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, o.ID)
	}
	if strings.Join(ids, ",") != "A,B,C" {
		t.Errorf("ids = %v", ids)
	}
	rs := p.all()
	if rs[0].query["relation"][0] != "owned" || rs[0].query["cursor"] != nil || rs[1].query["cursor"][0] != "c2" || rs[1].query["limit"][0] != "2" {
		t.Errorf("queries: %v, %v", rs[0].query, rs[1].query)
	}
}

func TestOnePage(t *testing.T) {
	p, c := newSign(t)
	p.on("GET", "/workspaces/self/signatures", answer{json: map[string]any{"items": []any{map[string]any{"id": "S", "environment": "prod"}}, "next_cursor": "n"}})
	page, err := c.Signatures.List(context.Background(), &SignaturesListParams{Environment: EnvironmentProd})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 1 || !page.HasNext() || page.NextCursor != "n" || page.Items[0].Environment != EnvironmentProd {
		t.Errorf("page = %+v", page)
	}
	if p.all()[0].query["environment"][0] != "prod" {
		t.Error("environment")
	}
}

func TestAListThatIsntPagedAndAnEscapedPath(t *testing.T) {
	p, c := newSign(t)
	p.on("GET", "/workspaces/self/organizations/a%2Fb/certificates", answer{json: map[string]any{"items": []any{}, "next_cursor": nil}})
	list, err := c.Certificates.List(context.Background(), "a/b")
	if err != nil || len(list.Items) != 0 || !list.NextCursor.IsNull() {
		t.Fatalf("%+v, %v", list, err)
	}
}

func TestAMemberSetToNullIsSentOneLeftOutIsNot(t *testing.T) {
	p, c := newSign(t)
	p.on("PATCH", "/workspaces/self/organizations/"+testOrg, answer{json: testOrganization(testOrg)})
	if _, err := c.Organizations.Update(context.Background(), testOrg, OrganizationUpdate{ContactEmail: Null[string]()}); err != nil {
		t.Fatal(err)
	}
	if body := strings.TrimSpace(p.all()[0].body); body != `{"contact_email":null}` {
		t.Errorf("body = %s", body)
	}
}

func TestADeleteAnswersNothing(t *testing.T) {
	p, c := newSign(t)
	p.on("DELETE", "/workspaces/self/api-keys/K", answer{status: 204})
	if err := c.APIKeys.Revoke(context.Background(), "K"); err != nil {
		t.Fatal(err)
	}
}
