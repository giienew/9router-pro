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
