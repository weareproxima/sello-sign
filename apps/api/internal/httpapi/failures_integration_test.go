package httpapi

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"

	"proxima.la/sello/sign/internal/auth"
	"proxima.la/sello/sign/internal/cache"
	"proxima.la/sello/sign/internal/model"
	"proxima.la/sello/sign/internal/ratelimit"
	"proxima.la/sello/sign/internal/retention"
	"proxima.la/sello/sign/internal/signing/countries"
	"proxima.la/sello/sign/internal/store"
)

func errorOf(t *testing.T, e map[string]any) (kind, detail string) {
	t.Helper()
	m, ok := e["error"].(map[string]any)
	if !ok {
		t.Fatalf("an entry without its error: %v", e)
	}
	return str(m, "type"), str(m, "detail")
}

// Every attempt with an organization that whoever asks may sign with is
// logged, with what the API answered; what comes before isn't.
func TestFailedSignatures(t *testing.T) {
	clk := &clock{now: time.Now().UTC().Truncate(time.Minute)}
	h := newHarness(t, func(d *Deps) { d.Now = clk.Now })
	ctx := context.Background()
	ana := h.person("ana", auth.Claims{})
	ws := h.space(ana, "Proveedor")
	org := h.organization(ana, ws, "Empresa", "0614", "SV")
	h.certificate(ana, ws, org, "test", "0614")
	key := h.key(ana, ws, "test", []string{"sign", "logs:read"}, "")
	prodKey := h.key(ana, ws, "prod", []string{"sign"}, "")
	list := func(query string) []map[string]any {
		t.Helper()
		return h.expect(h.do("GET", "/workspaces/"+ws+"/signatures"+query, ana, nil), 200).items(t)
	}

	// Before there's an organization to sign with, nothing is logged.
	h.expect(h.do("POST", "/signatures", "sign_test_nope", `{"id":"x"}`, "X-Organization-Id", org), 401)
	h.expect(h.do("POST", "/signatures", key, `{"id":"x"}`), 400, "organization-required")
	h.expect(h.do("POST", "/signatures", key, `{"id":"x"}`, "X-Organization-Id", "nope"), 404, "organization-not-found")
	h.expect(h.do("POST", "/signatures", h.key(ana, ws, "test", []string{"logs:read"}, ""), `{"id":"x"}`, "X-Organization-Id", org), 403, "forbidden")
	h.expect(h.do("POST", "/workspaces/"+ws+"/organizations/"+org+"/signatures?environment=x", ana, `{"id":"x"}`), 400)
	if log := list(""); len(log) != 0 {
		t.Fatalf("logged without an organization: %v", log)
	}

	expire := func(sql string) {
		t.Helper()
		if _, err := h.db.Pool().Exec(ctx, sql, org); err != nil {
			t.Fatal(err)
		}
	}
	big := `{"id":"` + strings.Repeat("a", maxDocument) + `"}`
	for _, tc := range []struct {
		name           string
		before         func()
		as, body, ct   string
		status         int
		kind           string
		document, sort string
		environment    string
	}{
		{name: "invalid", as: key, body: `{"type":"01"}`, status: 422, kind: "invalid-document", sort: "01"},
		{name: "unreadable", as: key, body: `not json`, status: 422, kind: "invalid-document"},
		{name: "media type", as: key, body: `<a/>`, ct: "text/plain", status: 415, kind: "unsupported-content-type"},
		{name: "not the country's", as: key, body: `<a/>`, ct: "application/xml", status: 415, kind: "unsupported-content-type"},
		{name: "empty", as: key, body: ``, ct: "application/json", status: 400, kind: "invalid-request"},
		{name: "too large", as: key, body: big, status: 413, kind: "payload-too-large"},
		{name: "no certificate", as: prodKey, body: `{"id":"p1","type":"03"}`, status: 409, kind: "certificate-not-active", document: "p1", sort: "03", environment: "prod"},
		{name: "expired", before: func() {
			expire(`UPDATE certificates SET not_after = now() - interval '1 day' WHERE organization_id = $1`)
		},
			as: key, body: `{"id":"e1","type":"01"}`, status: 409, kind: "certificate-expired", document: "e1", sort: "01"},
		{name: "the month's limit", before: func() { setLimits(t, h.db, ws, store.LimitsPatch{TestSignatures: limit(0)}) },
			as: key, body: `{"id":"m1"}`, status: 429, kind: "monthly-limit-reached", document: "m1"},
		{name: "the minute's limit", before: func() { setLimits(t, h.db, ws, store.LimitsPatch{RequestsPerMinute: limit(0)}) },
			as: key, body: `{"id":"r1"}`, status: 429, kind: "rate-limited", document: "r1"},
		{name: "a closed space", before: func() {
			if _, err := h.db.Pool().Exec(ctx, `UPDATE workspaces SET billing_closed_at = now() WHERE id = $1`, ws); err != nil {
				t.Fatal(err)
			}
		}, as: key, body: `{"id":"c1"}`, status: 403, kind: "workspace-closed", document: "c1"},
	} {
		if tc.before != nil {
			tc.before()
		}
		headers := []string{"X-Organization-Id", org}
		if tc.ct != "" {
			headers = append(headers, "Content-Type", tc.ct)
		}
		before := len(list("?limit=100"))
		r := h.expect(h.do("POST", "/signatures", tc.as, tc.body, headers...), tc.status, tc.kind)
		log := list("?limit=100")
		if len(log) != before+1 {
			t.Fatalf("%s: the log went from %d to %d", tc.name, before, len(log))
		}
		e := log[0]
		kind, detail := errorOf(t, e)
		env := tc.environment
		if env == "" {
			env = "test"
		}
		if e["status"] != "failed" || kind != tc.kind || detail != problemOf(t, r).Detail || e["document_id"] != tc.document ||
			e["document_type"] != tc.sort || e["environment"] != env || e["organization_id"] != org || str(e, "api_key_id") == "" ||
			e["user_id"] != nil || e["signed_by_workspace_id"] != ws {
			t.Fatalf("%s: logged %v, answered %s", tc.name, e, r.body)
		}
	}
	if _, err := h.db.Pool().Exec(ctx, `UPDATE workspaces SET billing_closed_at = NULL, max_test_signatures = NULL, requests_per_minute = NULL WHERE id = $1`, ws); err != nil {
		t.Fatal(err)
	}

	// From the panel too, with who tried.
	h.expect(h.do("POST", "/workspaces/"+ws+"/organizations/"+org+"/signatures?environment=test", ana, `{"id":"panel"}`), 409, "certificate-expired")
	if e := list("?limit=1")[0]; e["document_id"] != "panel" || e["user_id"] != "ana" || e["api_key_id"] != nil {
		t.Fatalf("from the panel: %v", e)
	}

	// None counts in the usage.
	if items := h.expect(h.do("GET", "/workspaces/"+ws+"/usage", ana, nil), 200).json(t)["items"].([]any); len(items) != 0 {
		t.Fatalf("a failure counted: %v", items)
	}

	// Signed, failed or both; the filter pages and an entry is read alone.
	expire(`UPDATE certificates SET not_after = now() + interval '1 day' WHERE organization_id = $1`)
	h.expect(h.do("POST", "/signatures", key, `{"id":"good"}`, "X-Organization-Id", org), 200)
	all, signed, failed := list("?limit=100"), list("?status=signed"), list("?status=failed&limit=100")
	if len(signed) != 1 || signed[0]["document_id"] != "good" || signed[0]["status"] != "signed" || signed[0]["error"] != nil {
		t.Fatalf("signed = %v", signed)
	}
	if len(failed) != 12 || len(all) != 13 || all[0]["document_id"] != "good" {
		t.Fatalf("%d failed of %d", len(failed), len(all))
	}
	var paged []map[string]any
	cursor := ""
	for {
		page := h.expect(h.do("GET", "/workspaces/self/signatures?status=failed&limit=5&cursor="+cursor, key, nil), 200)
		paged = append(paged, page.items(t)...)
		if cursor, _ = page.json(t)["next_cursor"].(string); cursor == "" {
			break
		}
	}
	if len(paged) != 12 || paged[11]["id"] != failed[11]["id"] {
		t.Fatalf("paged %d failures", len(paged))
	}
	if only := list("?status=failed&environment=prod"); len(only) != 1 || only[0]["document_id"] != "p1" {
		t.Fatalf("failed in prod = %v", only)
	}
	one := h.expect(h.do("GET", "/workspaces/self/signatures/"+str(failed[0], "id"), key, nil), 200).json(t)
	if kind, _ := errorOf(t, one); kind != "certificate-expired" || one["status"] != "failed" {
		t.Fatalf("one entry = %v", one)
	}
	h.expect(h.do("GET", "/workspaces/"+ws+"/signatures?status=error", ana, nil), 400, "invalid-request")

	// The export has them.
	var export struct {
		Signatures []map[string]any `json:"signatures"`
	}
	if err := json.Unmarshal(h.expect(h.do("GET", "/workspaces/"+ws+"/export", ana, nil), 200).body, &export); err != nil {
		t.Fatal(err)
	}
	if len(export.Signatures) != 13 || export.Signatures[1]["status"] != "failed" {
		t.Fatalf("exported %d entries", len(export.Signatures))
	}

	// And they last what the space's signatures do.
	setLimits(t, h.db, ws, store.LimitsPatch{RetentionDays: limit(7)})
	if _, purged, err := retention.Once(ctx, h.db, clk.Now().AddDate(0, 0, 8)); err != nil || purged.Signatures != 13 {
		t.Fatalf("purged %d entries: %v", purged.Signatures, err)
	}
}

// What a document says of itself is logged only as far as it can be.
func TestDocumentFieldsLogged(t *testing.T) {
	h := newHarness(t, nil)
	ana := h.person("ana", auth.Claims{})
	ws := h.space(ana, "Proveedor")
	org := h.organization(ana, ws, "Empresa", "0614", "SV")
	h.certificate(ana, ws, org, "test", "0614")
	key := h.key(ana, ws, "test", []string{"sign"}, "")
	prodKey := h.key(ana, ws, "prod", []string{"sign"}, "")
	long := strings.Repeat("9", 5000)
	h.expect(h.do("POST", "/signatures", key, `{"id":"a\u0000b"}`, "X-Organization-Id", org), 200)
	h.expect(h.do("POST", "/signatures", prodKey, `{"id":"c\u0000d","type":"`+long+`"}`, "X-Organization-Id", org), 409)
	log := h.expect(h.do("GET", "/workspaces/"+ws+"/signatures", ana, nil), 200).items(t)
	if len(log) != 2 || log[1]["document_id"] != "ab" || log[0]["document_id"] != "cd" || log[0]["document_type"] != long[:200] {
		t.Fatalf("log = %v", log)
	}
	usage := h.expect(h.do("GET", "/workspaces/"+ws+"/usage", ana, nil), 200).json(t)
	if items := usage["items"].([]any); len(items) != 1 || items[0].(map[string]any)["signatures"] != float64(1) {
		t.Fatalf("usage = %v", usage)
	}
}

// The owner of an organization sees what failed with it in another space,
// but not what stopped that space itself.
func TestFailedSignaturesByDelegation(t *testing.T) {
	h := newHarness(t, nil)
	ana, carl := h.person("ana", auth.Claims{}), h.person("carl", auth.Claims{})
	owner, erp := h.space(ana, "Dueño"), h.space(carl, "ERP")
	org := h.organization(ana, owner, "Empresa", "0614", "SV")
	h.expect(h.do("POST", "/workspaces/"+owner+"/organizations/"+org+"/delegations", ana,
		map[string]any{"workspace_id": erp, "scopes": []string{"sign"}}), 201)
	erpKey := h.key(carl, erp, "test", []string{"sign", "logs:read"}, "")

	h.expect(h.do("POST", "/signatures", erpKey, `{"id":"organization's"}`, "X-Organization-Id", org), 409, "certificate-not-active")
	setLimits(t, h.db, erp, store.LimitsPatch{TestSignatures: limit(0)})
	h.expect(h.do("POST", "/signatures", erpKey, `{"id":"month"}`, "X-Organization-Id", org), 429, "monthly-limit-reached")
	setLimits(t, h.db, erp, store.LimitsPatch{RequestsPerMinute: limit(0)})
	h.expect(h.do("POST", "/signatures", erpKey, `{"id":"minute"}`, "X-Organization-Id", org), 429, "rate-limited")
	if _, err := h.db.Pool().Exec(context.Background(), `UPDATE workspaces SET billing_closed_at = now() WHERE id = $1`, erp); err != nil {
		t.Fatal(err)
	}
	h.expect(h.do("POST", "/signatures", erpKey, `{"id":"closed"}`, "X-Organization-Id", org), 403, "workspace-closed")

	theirs := h.expect(h.do("GET", "/workspaces/self/signatures", erpKey, nil), 200).items(t)
	if len(theirs) != 4 {
		t.Fatalf("the delegate's log = %v", theirs)
	}
	for _, query := range []string{"", "?status=failed", "?organization_id=" + org} {
		log := h.expect(h.do("GET", "/workspaces/"+owner+"/signatures"+query, ana, nil), 200).items(t)
		if len(log) != 1 || log[0]["document_id"] != "organization's" || log[0]["signed_by_workspace_id"] != erp || log[0]["api_key_id"] != nil {
			t.Fatalf("the owner's log%s = %v", query, log)
		}
	}
	for _, e := range theirs[:3] {
		h.expect(h.do("GET", "/workspaces/"+owner+"/signatures/"+str(e, "id"), ana, nil), 404, "signature-not-found")
	}
	h.expect(h.do("GET", "/workspaces/"+owner+"/signatures/"+str(theirs[3], "id"), ana, nil), 200)

	// The owner's own limits, it does see.
	setLimits(t, h.db, owner, store.LimitsPatch{TestSignatures: limit(0)})
	h.expect(h.do("POST", "/workspaces/"+owner+"/organizations/"+org+"/signatures?environment=test", ana, `{"id":"own"}`), 429)
	if log := h.expect(h.do("GET", "/workspaces/"+owner+"/signatures?limit=1", ana, nil), 200).items(t); log[0]["document_id"] != "own" {
		t.Fatalf("the owner's own failure = %v", log)
	}
}

// brokenLimiter is Valkey down.
type brokenLimiter struct{}

func (brokenLimiter) Take(context.Context, time.Time, ...ratelimit.Bucket) (ratelimit.Result, error) {
	return ratelimit.Result{}, errors.New("connection refused")
}

// An integration that fails without end fills neither the log nor another
// organization's part of it, and always gets the same answer.
func TestFailedSignaturesPerMinute(t *testing.T) {
	clk := &clock{now: time.Date(2026, 11, 20, 10, 0, 10, 0, time.UTC)}
	h := newHarness(t, func(d *Deps) { d.Now = clk.Now })
	ana := h.person("ana", auth.Claims{})
	ws := h.space(ana, "Proveedor")
	stuck, other := h.organization(ana, ws, "Empresa", "0614", "SV"), h.organization(ana, ws, "Otra", "0615", "SV")
	key := h.key(ana, ws, "test", []string{"sign"}, "")
	count := func(org string) (n int) {
		t.Helper()
		if err := h.db.Pool().QueryRow(context.Background(), `SELECT count(*) FROM signing_log WHERE organization_id = $1`, org).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	try := func(org string) {
		t.Helper()
		h.expect(h.do("POST", "/signatures", key, `{"id":"x"}`, "X-Organization-Id", org), 409, "certificate-not-active")
	}
	for range maxFailuresPerMinute + 5 {
		try(stuck)
	}
	try(other)
	if a, b := count(stuck), count(other); a != maxFailuresPerMinute || b != 1 {
		t.Fatalf("logged %d and %d, want %d and 1", a, b, maxFailuresPerMinute)
	}
	// Nor does it take the part of another space with the same organization.
	carl := h.person("carl", auth.Claims{})
	erp := h.space(carl, "ERP")
	h.expect(h.do("POST", "/workspaces/"+ws+"/organizations/"+stuck+"/delegations", ana,
		map[string]any{"workspace_id": erp, "scopes": []string{"sign"}}), 201)
	erpKey := h.key(carl, erp, "test", []string{"sign", "logs:read"}, "")
	h.expect(h.do("POST", "/signatures", erpKey, `{"id":"x"}`, "X-Organization-Id", stuck), 409, "certificate-not-active")
	if log := h.expect(h.do("GET", "/workspaces/self/signatures", erpKey, nil), 200).items(t); len(log) != 1 {
		t.Fatalf("the other space's log = %v", log)
	}
	// A good signature is always logged.
	h.certificate(ana, ws, stuck, "test", "0614")
	h.expect(h.do("POST", "/signatures", key, `{"id":"good"}`, "X-Organization-Id", stuck), 200)
	if n := count(stuck); n != maxFailuresPerMinute+2 {
		t.Fatalf("the signature wasn't logged: %d", n)
	}
	// The next minute shows it goes on.
	clk.add(time.Minute)
	try(other)
	if n := count(other); n != 2 {
		t.Fatalf("the next minute: %d", n)
	}
	// Without the limiter they're logged all the same.
	h.server.Limiter = brokenLimiter{}
	try(other)
	if n := count(other); n != 3 {
		t.Fatalf("without the limiter: %d", n)
	}
}

// Sign's own failures are logged without what went wrong inside; that
// whoever asked left isn't one.
func TestInternalFailuresLogged(t *testing.T) {
	fail := errors.New("secret innards")
	h := newHarness(t, func(d *Deps) {
		d.Signer = NewSigner(testKeyring(t), cache.NewMaterial(100, time.Minute), testRegistry(), []string{"SV"},
			func(context.Context, string, model.Environment) (store.Certificate, []byte, error) {
				return store.Certificate{}, nil, fail
			})
	})
	ana := h.person("ana", auth.Claims{})
	ws := h.space(ana, "Proveedor")
	org := h.organization(ana, ws, "Empresa", "0614", "SV")
	key := h.key(ana, ws, "test", []string{"sign", "logs:read"}, "")
	h.expect(h.do("POST", "/signatures", key, `{"id":"i1"}`, "X-Organization-Id", org), 500, "internal")
	r := h.expect(h.do("GET", "/workspaces/self/signatures", key, nil), 200)
	log := r.items(t)
	if kind, detail := errorOf(t, log[0]); len(log) != 1 || kind != "internal" || detail != errInternal.Detail || strings.Contains(string(r.body), "innards") {
		t.Fatalf("log = %s", r.body)
	}

	gone, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequest("POST", "/signatures", nil).WithContext(gone)
	o := store.Organization{ID: org, Country: "SV"}
	entry := store.NewSignature{OrganizationID: org, SignedByWorkspaceID: ws, Environment: model.Test, At: h.server.Now()}
	a := attempt{body: []byte(`{"id":"gone"}`), contentType: "application/json"}
	h.server.recordFailure(req, o, entry, a, errInternal)
	h.server.recordFailure(req, o, entry, a, errCountryNotEnabled)
	log = h.expect(h.do("GET", "/workspaces/self/signatures", key, nil), 200).items(t)
	if kind, _ := errorOf(t, log[0]); len(log) != 2 || kind != "country-not-enabled" || log[0]["document_id"] != "gone" {
		t.Fatalf("log = %s", fmt.Sprint(log))
	}
}

// hungLimiter is Valkey that takes the connection and never answers.
type hungLimiter struct{}

func (hungLimiter) Take(ctx context.Context, _ time.Time, _ ...ratelimit.Bucket) (ratelimit.Result, error) {
	<-ctx.Done()
	return ratelimit.Result{}, ctx.Err()
}

// Whatever happens to log a failure, its answer is the same and comes soon.
func TestLoggingAFailureNeverHoldsItsAnswer(t *testing.T) {
	h := newHarness(t, nil)
	ctx := context.Background()
	ana := h.person("ana", auth.Claims{})
	ws := h.space(ana, "Proveedor")
	org := h.organization(ana, ws, "Empresa", "0614", "SV")
	key := h.key(ana, ws, "test", []string{"sign", "logs:read"}, "")
	try := func(body string) time.Duration {
		t.Helper()
		start := time.Now()
		h.expect(h.do("POST", "/signatures", key, body, "X-Organization-Id", org), 409, "certificate-not-active")
		return time.Since(start)
	}
	newest := func(n int) map[string]any {
		t.Helper()
		log := h.expect(h.do("GET", "/workspaces/self/signatures", key, nil), 200).items(t)
		if len(log) != n {
			t.Fatalf("%d entries, want %d: %v", len(log), n, log)
		}
		return log[0]
	}

	// Reading which document it was panics: it's logged without its id.
	try(panicBody)
	if e := newest(1); e["document_id"] != "" {
		t.Fatalf("entry = %v", e)
	}
	// One too large to read again.
	try(`{"id":"` + strings.Repeat("a", maxIdentified) + `"}`)
	if e := newest(2); e["document_id"] != "" {
		t.Fatalf("entry = %v", e)
	}
	// The limiter hangs: it's logged without it.
	limiter := h.server.Limiter
	h.server.Limiter = hungLimiter{}
	try(`{"id":"hung"}`)
	if e := newest(3); e["document_id"] != "hung" {
		t.Fatalf("entry = %v", e)
	}
	h.server.Limiter = limiter
	// The log hangs: the answer waits recordTimeout at most.
	tx, err := h.db.Pool().Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `LOCK TABLE signing_log IN ACCESS EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	release := time.AfterFunc(4*recordTimeout, func() { _ = tx.Rollback(ctx) })
	defer release.Stop()
	if took := try(`{"id":"locked"}`); took < recordTimeout || took > 3*recordTimeout {
		t.Fatalf("answered in %s", took)
	}

	// Signing panics: it's an internal failure as any other.
	if err := tx.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	h.certificate(ana, ws, org, "test", "0614")
	h.expect(h.do("POST", "/signatures", key, panicBody, "X-Organization-Id", org), 500, "internal")
	if kind, _ := errorOf(t, newest(4)); kind != "internal" {
		t.Fatalf("logged as %s", kind)
	}
}

// With the real countries, a document made to be expensive to read costs
// nothing to whoever is refused before signing it, nor to Sign itself.
func TestHostileDocumentsRefused(t *testing.T) {
	db := testStore(t)
	h := newHarness(t, func(d *Deps) {
		d.Store = db
		d.Signer = NewSigner(testKeyring(t), cache.NewMaterial(100, time.Minute), countries.Registry(), []string{"SV", "CR"}, db.ActiveMaterial)
	})
	ana := h.person("ana", auth.Claims{})
	ws := h.space(ana, "Proveedor")
	sv, cr := h.organization(ana, ws, "Empresa", "06141234567890", "SV"), h.organization(ana, ws, "Empresa", "3101123456", "CR")
	key := h.key(ana, ws, "test", []string{"sign", "logs:read"}, "")
	var wide strings.Builder
	for i := 0; wide.Len() < maxIdentified/2; i++ {
		fmt.Fprintf(&wide, " b%d=''", i)
	}
	for name, tc := range map[string]struct{ org, body, ct string }{
		"nested arrays":       {sv, strings.Repeat("[", maxDocument-1), "application/json"},
		"nested arrays, 1 MB": {sv, strings.Repeat("[", maxIdentified), "application/json"},
		"nested objects":      {sv, strings.Repeat(`{"a":`, maxIdentified/5), "application/json"},
		"<?>":                 {cr, "<?>", "application/xml"},
		"wide":                {cr, "<a" + wide.String() + "/>", "application/xml"},
		"nested elements":     {cr, "<p:a xmlns:p='u'>" + strings.Repeat("<p:a>", maxIdentified/6), "application/xml"},
	} {
		start := time.Now()
		h.expect(h.do("POST", "/signatures", key, tc.body, "X-Organization-Id", tc.org, "Content-Type", tc.ct), 409, "certificate-not-active")
		if took := time.Since(start); took > recordTimeout {
			t.Errorf("%s: answered in %s", name, took)
		}
	}
	if log := h.expect(h.do("GET", "/workspaces/self/signatures", key, nil), 200).items(t); len(log) != 6 {
		t.Fatalf("logged %d of 6", len(log))
	}
}

// Whoever leaves while sending the document failed at nothing.
func TestCutOffUploadsAreNotLogged(t *testing.T) {
	h := newHarness(t, nil)
	ana := h.person("ana", auth.Claims{})
	ws := h.space(ana, "Proveedor")
	org := h.organization(ana, ws, "Empresa", "0614", "SV")
	key := h.key(ana, ws, "test", []string{"sign", "logs:read"}, "")
	for _, head := range []string{"Content-Length: 1000\r\n\r\n{", "Transfer-Encoding: chunked\r\n\r\n3e8\r\n{"} {
		c, err := net.Dial("tcp", h.http.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fmt.Fprintf(c, "POST /signatures HTTP/1.1\r\nHost: x\r\nX-API-Key: %s\r\nX-Organization-Id: %s\r\nContent-Type: application/json\r\n%s", key, org, head); err != nil {
			t.Fatal(err)
		}
		// Only the sending half: the answer says that the server is done.
		if err := c.(*net.TCPConn).CloseWrite(); err != nil {
			t.Fatal(err)
		}
		res, err := http.ReadResponse(bufio.NewReader(c), nil)
		if err != nil || res.StatusCode != 400 {
			t.Fatalf("%v, %v", res, err)
		}
		c.Close()
	}
	if log := h.expect(h.do("GET", "/workspaces/self/signatures", key, nil), 200).items(t); len(log) != 0 {
		t.Fatalf("logged = %v", log)
	}
	for err, want := range map[error]bool{
		nil: false, io.ErrUnexpectedEOF: true, errors.New("invalid byte in chunk length"): false,
		&net.OpError{Op: "read", Err: syscall.ECONNRESET}: true, &net.OpError{Op: "read", Err: os.ErrDeadlineExceeded}: false,
	} {
		if got := cutOff(err); got != want {
			t.Errorf("cutOff(%v) = %v", err, got)
		}
	}
}
