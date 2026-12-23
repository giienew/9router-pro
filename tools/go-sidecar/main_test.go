package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func testSidecar(t *testing.T, upstream http.Handler, max int, wait time.Duration) *httptest.Server {
	t.Helper()
	up := httptest.NewServer(upstream)
	t.Cleanup(up.Close)
	u, _ := url.Parse(up.URL)
	s := httptest.NewServer(newSidecar(config{upstream: u, maxInflight: max, queueWait: wait}))
	t.Cleanup(s.Close)
	return s
}

func TestProxyPreservesChatAndClientIP(t *testing.T) {
	var gotIP, gotAuth string
	s := testSidecar(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotIP = r.Header.Get("X-Forwarded-For")
		gotAuth = r.Header.Get("Authorization")
		body, _ := io.ReadAll(r.Body)
		fmt.Fprintf(w, `{"echo":%s}`, body)
	}), 4, time.Second)
	resp, err := http.Post(s.URL+"/v1/chat/completions", "application/json",
		strings.NewReader(`{"model":"x"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 || !strings.Contains(string(out), `"model":"x"`) {
		t.Fatalf("status %d body %s", resp.StatusCode, out)
	}
	if gotIP != "127.0.0.1" {
		t.Fatalf("client ip not forwarded: %q", gotIP)
	}
	_ = gotAuth
}

func TestSSEFlushesImmediately(t *testing.T) {
	release := make(chan struct{})
	s := testSidecar(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		<-release
		fmt.Fprint(w, "data: [DONE]\n\n")
	}), 4, time.Second)
	resp, err := http.Post(s.URL+"/v1/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	buf := make([]byte, 64)
	done := make(chan int, 1)
	go func() { n, _ := resp.Body.Read(buf); done <- n }()
	select {
	case n := <-done:
		if !strings.Contains(string(buf[:n]), "first") {
			t.Fatalf("unexpected first chunk %q", buf[:n])
		}
	case <-time.After(2 * time.Second):
		t.Fatal("first SSE chunk was buffered")
	}
	close(release)
	_, _ = io.ReadAll(resp.Body)
}

func TestConcurrencyGuardSheds(t *testing.T) {
	release := make(chan struct{})
	var once sync.Once
	s := testSidecar(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		once.Do(func() { <-release })
		fmt.Fprint(w, `{}`)
	}), 1, 50*time.Millisecond)
	first := make(chan struct{})
	go func() {
		resp, err := http.Post(s.URL+"/v1/chat/completions", "application/json", strings.NewReader(`{}`))
		if err == nil {
			resp.Body.Close()
		}
		close(first)
	}()
	time.Sleep(100 * time.Millisecond) // first request holds the only slot
	resp, err := http.Post(s.URL+"/v1/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 shed, got %d", resp.StatusCode)
	}
	close(release)
	<-first
}

func TestNonHotPathNotGuarded(t *testing.T) {
	s := testSidecar(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "ok")
	}), 1, 0)
	resp, err := http.Get(s.URL + "/dashboard")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("dashboard proxy status %d", resp.StatusCode)
	}
}

func TestHealthMetricsLocalOnly(t *testing.T) {
	s := testSidecar(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "node")
	}), 4, time.Second)
	// Direct loopback: sidecar answers itself.
	resp, err := http.Get(s.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(body), `"sidecar"`) {
		t.Fatalf("local healthz status %d body %s", resp.StatusCode, body)
	}
	// Through the public tunnel (forwarding headers present): must not
	// leak sidecar health/metrics, falls through to Node instead.
	for _, path := range []string{"/healthz", "/metrics"} {
		req, _ := http.NewRequest("GET", s.URL+path, nil)
		req.Header.Set("X-Forwarded-For", "203.0.113.7")
		req.Header.Set("CF-Connecting-IP", "203.0.113.7")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if strings.Contains(string(body), `"sidecar"`) || strings.Contains(string(body), `"inflight"`) {
			t.Fatalf("public %s leaked sidecar data: %s", path, body)
		}
	}
}

func TestMetricsPrometheusAndJSON(t *testing.T) {
	s := testSidecar(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{}`)
	}), 4, time.Second)
	resp, err := http.Post(s.URL+"/v1/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	resp, err = http.Get(s.URL + "/metrics")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	text := string(body)
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Fatalf("metrics content type %q", ct)
	}
	for _, want := range []string{
		`ninerouter_sidecar_requests_total{route="chat",status_class="2xx"} 1`,
		"ninerouter_sidecar_request_duration_seconds_bucket{le=\"+Inf\"} 1",
		"ninerouter_sidecar_inflight 0",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("metrics missing %q in:\n%s", want, text)
		}
	}

	resp, err = http.Get(s.URL + "/metrics?format=json")
	if err != nil {
		t.Fatal(err)
	}
	body, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(body), `"inflight"`) {
		t.Fatalf("json metrics shape lost: %s", body)
	}
}
