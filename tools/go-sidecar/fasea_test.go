package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func staticFixture(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, ".next", "static", "chunks"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "public", "icons"), 0o755); err != nil {
		t.Fatal(err)
	}
	big := strings.Repeat("console.log('9router');", 200)
	if err := os.WriteFile(filepath.Join(root, ".next", "static", "chunks", "app-abc123.js"), []byte(big), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "public", "icons", "logo.png"), []byte("\x89PNG"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "public", "sw.js"), []byte("// sw"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "secret.txt"), []byte("nope"), 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

func sidecarFor(t *testing.T, upstream string, staticDir string) *sidecar {
	t.Helper()
	up, err := url.Parse(upstream)
	if err != nil {
		t.Fatal(err)
	}
	return newSidecar(config{
		upstream: up, maxInflight: 8, queueWait: time.Second,
		staticDir: staticDir, modelsTTL: 30 * time.Second,
	})
}

func TestStaticServedFromDisk(t *testing.T) {
	root := staticFixture(t)
	upstreamHits := atomic.Int64{}
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		w.WriteHeader(http.StatusTeapot)
	}))
	defer up.Close()
	sc := sidecarFor(t, up.URL, root)

	// Hashed asset: immutable + ETag + gzip when accepted.
	req := httptest.NewRequest("GET", "/_next/static/chunks/app-abc123.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	sc.ServeHTTP(rec, req)
	if rec.Code != 200 || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("static gzip: code=%d enc=%q", rec.Code, rec.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("cache-control=%q", rec.Header().Get("Cache-Control"))
	}
	etag := rec.Header().Get("ETag")
	if etag == "" || rec.Header().Get("X-Static-Served-By") != "go-sidecar" {
		t.Fatalf("etag/header missing: %q", etag)
	}

	// Conditional request: 304, still no Node.
	req = httptest.NewRequest("GET", "/_next/static/chunks/app-abc123.js", nil)
	req.Header.Set("If-None-Match", etag)
	rec = httptest.NewRecorder()
	sc.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotModified {
		t.Fatalf("etag revalidate code=%d", rec.Code)
	}

	// Range request on the plain path.
	req = httptest.NewRequest("GET", "/_next/static/chunks/app-abc123.js", nil)
	req.Header.Set("Range", "bytes=0-9")
	rec = httptest.NewRecorder()
	sc.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent || rec.Body.Len() != 10 {
		t.Fatalf("range code=%d len=%d", rec.Code, rec.Body.Len())
	}

	// Public icon + service worker cache policy.
	rec = httptest.NewRecorder()
	sc.ServeHTTP(rec, httptest.NewRequest("GET", "/icons/logo.png", nil))
	if rec.Code != 200 || !strings.Contains(rec.Header().Get("Cache-Control"), "max-age=86400") {
		t.Fatalf("icon code=%d cc=%q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	rec = httptest.NewRecorder()
	sc.ServeHTTP(rec, httptest.NewRequest("GET", "/sw.js", nil))
	if rec.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("sw cc=%q", rec.Header().Get("Cache-Control"))
	}

	// Traversal and missing files fall through to Node, never disk.
	for _, p := range []string{"/_next/static/../secret.txt", "/_next/static/chunks/missing.js", "/secret.txt"} {
		rec = httptest.NewRecorder()
		sc.ServeHTTP(rec, httptest.NewRequest("GET", p, nil))
		if rec.Code != http.StatusTeapot {
			t.Fatalf("%s code=%d, want upstream fallback", p, rec.Code)
		}
	}
	if upstreamHits.Load() != 3 {
		t.Fatalf("upstream hits=%d, want only the 3 fallbacks", upstreamHits.Load())
	}
}

func TestStaticRootResolution(t *testing.T) {
	root := staticFixture(t)
	if got := resolveStaticRoot(root); got != root {
		t.Fatalf("explicit root=%q", got)
	}
	if got := resolveStaticRoot(filepath.Join(root, "nope")); got != "" {
		t.Fatalf("invalid explicit root must disable, got %q", got)
	}
	// No root: sidecar still proxies (feature off, never broken).
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))
	defer up.Close()
	sc := sidecarFor(t, up.URL, filepath.Join(root, "nope"))
	rec := httptest.NewRecorder()
	sc.ServeHTTP(rec, httptest.NewRequest("GET", "/_next/static/chunks/app-abc123.js", nil))
	if rec.Code != http.StatusTeapot {
		t.Fatalf("no-root fallback code=%d", rec.Code)
	}
}

func TestModelsCachePerKeyIsolation(t *testing.T) {
	hits := atomic.Int64{}
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch r.Header.Get("Authorization") {
		case "Bearer key-restricted-a":
			fmt.Fprint(w, `{"object":"list","data":[{"id":"only-a"}]}`)
		case "Bearer key-restricted-b":
			fmt.Fprint(w, `{"object":"list","data":[{"id":"only-b"}]}`)
		default:
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"error":{"message":"unauthorized"}}`)
		}
	}))
	defer up.Close()
	sc := sidecarFor(t, up.URL, "")

	get := func(auth string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/v1/models", nil)
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		req.RemoteAddr = "203.0.113.7:1234"
		rec := httptest.NewRecorder()
		sc.ServeHTTP(rec, req)
		return rec
	}

	a1 := get("Bearer key-restricted-a")
	a2 := get("Bearer key-restricted-a")
	b1 := get("Bearer key-restricted-b")
	if !strings.Contains(a1.Body.String(), "only-a") || a1.Header().Get("X-9Router-Cache") != "MISS" {
		t.Fatalf("a1 %d %q cache=%q", a1.Code, a1.Body.String(), a1.Header().Get("X-9Router-Cache"))
	}
	if !strings.Contains(a2.Body.String(), "only-a") || a2.Header().Get("X-9Router-Cache") != "HIT" {
		t.Fatalf("a2 must be cached only-a, got %q cache=%q", a2.Body.String(), a2.Header().Get("X-9Router-Cache"))
	}
	if !strings.Contains(b1.Body.String(), "only-b") {
		t.Fatalf("restricted key B leaked A's catalog: %q", b1.Body.String())
	}
	// 401 is never cached: two unauthenticated calls both reach Node.
	if get("").Code != 401 || get("").Code != 401 {
		t.Fatal("unauthenticated models must stay 401")
	}
	if hits.Load() != 4 { // a miss, b miss, 2x unauth
		t.Fatalf("upstream hits=%d want 4", hits.Load())
	}
}

func TestModelsCacheStaleIfError(t *testing.T) {
	fail := atomic.Bool{}
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fail.Load() {
			w.WriteHeader(http.StatusBadGateway)
			fmt.Fprint(w, `{"error":{"message":"down"}}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"object":"list","data":[{"id":"m1"}]}`)
	}))
	defer up.Close()
	sc := sidecarFor(t, up.URL, "")
	sc.cfg.modelsTTL = time.Millisecond // expire immediately, stay in stale window

	get := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/v1/models", nil)
		req.Header.Set("Authorization", "Bearer k")
		req.RemoteAddr = "203.0.113.9:1234"
		rec := httptest.NewRecorder()
		sc.ServeHTTP(rec, req)
		return rec
	}
	if rec := get(); rec.Code != 200 {
		t.Fatalf("prime code=%d", rec.Code)
	}
	time.Sleep(5 * time.Millisecond)
	fail.Store(true)
	rec := get()
	if rec.Code != 200 || rec.Header().Get("X-9Router-Cache") != "STALE" ||
		!strings.Contains(rec.Body.String(), "m1") {
		t.Fatalf("stale-if-error code=%d cache=%q body=%q", rec.Code, rec.Header().Get("X-9Router-Cache"), rec.Body.String())
	}
}
