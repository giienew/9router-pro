package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testConfig(t *testing.T, upstream string) config {
	t.Helper()
	return config{
		upstream: upstream, upstreamKey: "sk-test-secret-key",
		port: 20129, rpm: 30, ipDayReq: 1000, ipDayTokens: 10_000_000,
		dayTokens: 300_000_000, maxInflight: 64, maxInflightIP: 8,
		blocked: map[string]bool{}, statePath: filepath.Join(t.TempDir(), "state.json"),
	}
}

func TestParseLimitFailClosed(t *testing.T) {
	for raw, want := range map[string]int64{
		"": 30, "abc": 30, "0": 30, "-5": 30, "45": 45, "45.9": 45,
	} {
		if got := parseLimit(raw, 30, 1, 1<<62); got != want {
			t.Errorf("parseLimit(%q)=%d want %d", raw, got, want)
		}
	}
}

func TestLimitsAndReservation(t *testing.T) {
	cfg := testConfig(t, "http://127.0.0.1:1")
	cfg.rpm = 2
	cfg.dayTokens = 1000
	s := newServer(cfg)

	a1, errKind := s.acquireLimits("203.0.113.1", false, 600)
	if errKind != "" {
		t.Fatalf("first admission: %s", errKind)
	}
	// Reservation counts against the global cap before settlement.
	if _, errKind := s.acquireLimits("203.0.113.2", false, 600); errKind != "global-day-tokens" {
		t.Fatalf("overshoot admission err=%q", errKind)
	}
	a1.release(500)
	// Settled 500 + reserve 600 > 1000 still blocked; 400 fits.
	if _, errKind := s.acquireLimits("203.0.113.2", false, 600); errKind != "global-day-tokens" {
		t.Fatalf("settled+reserve err=%q", errKind)
	}
	a2, errKind := s.acquireLimits("203.0.113.1", false, 400)
	if errKind != "" {
		t.Fatalf("second admission: %s", errKind)
	}
	a2.release(0)
	// RPM: bucket for .1 already used 2 this minute.
	if _, errKind := s.acquireLimits("203.0.113.1", false, 0); errKind != "rate" {
		t.Fatalf("rpm err=%q", errKind)
	}
	// Loopback-direct skips per-IP caps but not the global cap.
	loop, errKind := s.acquireLimits("127.0.0.1", true, 100)
	if errKind != "" {
		t.Fatalf("loopback admission: %s", errKind)
	}
	loop.release(0)
	// Blocklist wins even for loopback.
	s.cfg.blocked["127.0.0.1"] = true
	if _, errKind := s.acquireLimits("127.0.0.1", true, 0); errKind != "blocked" {
		t.Fatalf("blocked err=%q", errKind)
	}
	// State persisted in the Node format.
	s.flushState()
	raw, err := os.ReadFile(cfg.statePath)
	if err != nil {
		t.Fatal(err)
	}
	var state proxyState
	if json.Unmarshal(raw, &state) != nil || state.GlobalTokens != 500 {
		t.Fatalf("state=%s", raw)
	}
	if st, _ := os.Stat(cfg.statePath); st.Mode().Perm() != 0o600 {
		t.Fatalf("state mode=%o", st.Mode().Perm())
	}
}

func TestClientIPTrustRules(t *testing.T) {
	cfg := testConfig(t, "http://127.0.0.1:1")
	s := newServer(cfg)
	req := httptest.NewRequest("GET", "/v1/models", nil)
	req.RemoteAddr = "127.0.0.1:9999"
	req.Header.Set("X-Forwarded-For", "198.51.100.9")
	if ip := s.clientIP(req); ip != "127.0.0.1" {
		t.Fatalf("XFF trusted by default: %s", ip)
	}
	req.Header.Set("CF-Connecting-IP", "198.51.100.10")
	if ip := s.clientIP(req); ip != "198.51.100.10" {
		t.Fatalf("CF ip=%s", ip)
	}
	if isDirectLoopback(req) {
		t.Fatal("forwarded headers must not count as direct loopback")
	}
	req2 := httptest.NewRequest("GET", "/v1/models", nil)
	req2.RemoteAddr = "127.0.0.1:9999"
	if !isDirectLoopback(req2) {
		t.Fatal("plain loopback must be direct")
	}
	s.cfg.trustXFF = true
	req3 := httptest.NewRequest("GET", "/v1/models", nil)
	req3.RemoteAddr = "127.0.0.1:9999"
	req3.Header.Set("X-Forwarded-For", "198.51.100.11, 10.0.0.1")
	if ip := s.clientIP(req3); ip != "198.51.100.11" {
		t.Fatalf("trusted XFF ip=%s", ip)
	}
}

func TestRedactionSplitAcrossChunks(t *testing.T) {
	cfg := testConfig(t, "http://127.0.0.1:1")
	s := newServer(cfg)
	r := &streamRedactor{variants: s.secretVariants()}
	out := string(r.push([]byte("error: invalid key sk-test-sec")))
	out += string(r.push([]byte("ret-key oops")))
	out += string(r.flush())
	if strings.Contains(out, "sk-test-secret-key") || !strings.Contains(out, "[redacted]") {
		t.Fatalf("stream redaction failed: %q", out)
	}
	stripped := s.stripSecrets(map[string]any{
		"api_key": "sk-test-secret-key",
		"nested":  map[string]any{"message": "key is sk-test-secret-key"},
	}).(map[string]any)
	raw, _ := json.Marshal(stripped)
	if strings.Contains(string(raw), "sk-test-secret-key") {
		t.Fatalf("stripSecrets leaked: %s", raw)
	}
}

func TestChatStreamingUsageAndState(t *testing.T) {
	var gotAuth, gotBody string
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		raw := make([]byte, 4096)
		n, _ := r.Body.Read(raw)
		gotBody = string(raw[:n])
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
		fmt.Fprint(w, "data: {\"usage\":{\"total_tokens\":1234}}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer up.Close()
	cfg := testConfig(t, up.URL)
	s := newServer(cfg)

	req := httptest.NewRequest("POST", "/v1/chat/completions",
		strings.NewReader(`{"model":"m","stream":true,"messages":[{"role":"user","content":"hi"}]}`))
	req.RemoteAddr = "127.0.0.1:5555"
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "[DONE]") {
		t.Fatalf("chat code=%d body=%q", rec.Code, rec.Body.String())
	}
	if gotAuth != "Bearer sk-test-secret-key" {
		t.Fatalf("upstream auth=%q", gotAuth)
	}
	if !strings.Contains(gotBody, "include_usage") {
		t.Fatalf("stream_options not injected: %s", gotBody)
	}
	s.mu.Lock()
	global := s.state.GlobalTokens
	s.mu.Unlock()
	if global != 1234 {
		t.Fatalf("globalTokens=%d want 1234", global)
	}
}

func TestModelsCacheAndUsageTotalsOnly(t *testing.T) {
	hits := 0
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/usage" {
			fmt.Fprint(w, `{"totals":{"tokens":42},"key":"sk-test-secret-key","rows":[{"id":"internal"}]}`)
			return
		}
		fmt.Fprint(w, `{"object":"list","data":[{"id":"subq-savant-1.4"}]}`)
	}))
	defer up.Close()
	s := newServer(testConfig(t, up.URL))

	for i := 0; i < 2; i++ {
		req := httptest.NewRequest("GET", "/v1/models", nil)
		req.RemoteAddr = "203.0.113.5:1111"
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, req)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), "subq-savant-1.4") {
			t.Fatalf("models code=%d body=%q", rec.Code, rec.Body.String())
		}
	}
	if hits != 1 {
		t.Fatalf("models cache hits=%d want 1 upstream", hits)
	}
	req := httptest.NewRequest("GET", "/v1/usage", nil)
	req.RemoteAddr = "203.0.113.5:1111"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if strings.Contains(rec.Body.String(), "sk-test-secret-key") ||
		strings.Contains(rec.Body.String(), "internal") ||
		!strings.Contains(rec.Body.String(), `"tokens":42`) {
		t.Fatalf("usage leak/shape: %q", rec.Body.String())
	}
	// Health + 404 shape.
	rec = httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest("GET", "/health", nil))
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"ok":true`) {
		t.Fatalf("health %d %q", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest("GET", "/nope", nil))
	if rec.Code != 404 {
		t.Fatalf("404 code=%d", rec.Code)
	}
}

func TestLimitMessageHasNasirContact(t *testing.T) {
	if !strings.Contains(limitMessages["global-day-tokens"], "hubungi Nasir") {
		t.Fatal("global supply message must keep the Nasir contact")
	}
}
