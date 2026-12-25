package main

import (
	"bytes"
	"compress/gzip"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

// Static asset serving (Fase A): the sidecar serves Next.js hashed
// assets and public/ files straight from the standalone build on disk,
// so dashboard asset traffic never touches the Node event loop (and
// never wakes a sleeping Node). Anything not found on disk falls
// through to the Node proxy untouched — a stale hashed chunk after a
// deploy behaves exactly as it did before this existed.
//
// Root resolution: SIDECAR_STATIC_DIR when set (must contain
// .next/static and/or public), else the first of cwd, the executable
// directory, cwd/.next/standalone, executable dir/.. and /app that
// looks like a standalone root. That covers PM2 (cwd = standalone
// dir), Docker/Easypanel (/app) and a binary dropped next to the
// standalone contents. No root found = feature off, proxy as before.

func isStaticRoot(dir string) bool {
	if dir == "" {
		return false
	}
	for _, sub := range []string{filepath.Join(".next", "static"), "public"} {
		if st, err := os.Stat(filepath.Join(dir, sub)); err == nil && st.IsDir() {
			return true
		}
	}
	return false
}

func resolveStaticRoot(configured string) string {
	if configured != "" {
		if isStaticRoot(configured) {
			return configured
		}
		return "" // explicit but wrong: serve nothing rather than a wrong build
	}
	candidates := []string{}
	if cwd, err := os.Getwd(); err == nil {
		candidates = append(candidates, cwd, filepath.Join(cwd, ".next", "standalone"))
	}
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		candidates = append(candidates, dir, filepath.Join(dir, ".."))
	}
	candidates = append(candidates, "/app")
	for _, c := range candidates {
		if isStaticRoot(c) {
			return c
		}
	}
	return ""
}

var staticMime = map[string]string{
	".js":          "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".json":        "application/json",
	".webmanifest": "application/manifest+json",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".jpeg":        "image/jpeg",
	".webp":        "image/webp",
	".gif":         "image/gif",
	".ico":         "image/x-icon",
	".woff":        "font/woff",
	".woff2":       "font/woff2",
	".ttf":         "font/ttf",
	".txt":         "text/plain; charset=utf-8",
	".xml":         "application/xml",
	".map":         "application/json",
}

func staticContentType(name string) string {
	if ct, ok := staticMime[strings.ToLower(filepath.Ext(name))]; ok {
		return ct
	}
	if ct := mime.TypeByExtension(filepath.Ext(name)); ct != "" {
		return ct
	}
	return "application/octet-stream"
}

// publicAssetAllowed keeps the public/ branch from shadowing API or
// dashboard routes: only known asset extensions, never app paths.
func publicAssetAllowed(p string) bool {
	for _, prefix := range []string{"/api/", "/dashboard", "/v1/", "/v1beta/", "/login"} {
		if strings.HasPrefix(p, prefix) {
			return false
		}
	}
	_, ok := staticMime[strings.ToLower(filepath.Ext(p))]
	return ok
}

// gzipCache holds compressed copies of hot text assets. Bounded: when
// the budget is exceeded the whole cache resets (assets are immutable,
// the next request simply recompresses).
type gzipCache struct {
	mu    sync.Mutex
	items map[string][]byte
	bytes int
}

const (
	gzipCacheBudget = 32 << 20
	gzipMaxFile     = 2 << 20
	gzipMinFile     = 1024
)

func (c *gzipCache) get(key string) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.items[key]
}

func (c *gzipCache) put(key string, data []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.items == nil {
		c.items = make(map[string][]byte)
	}
	if old, ok := c.items[key]; ok {
		c.bytes -= len(old)
	}
	if c.bytes+len(data) > gzipCacheBudget {
		c.items = make(map[string][]byte)
		c.bytes = 0
	}
	c.items[key] = data
	c.bytes += len(data)
}

func compressibleExt(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".js", ".css", ".json", ".svg", ".txt", ".xml", ".map", ".webmanifest":
		return true
	}
	return false
}

// serveStatic answers the request from disk when it maps to a real
// asset file. Returns false to fall through to the Node proxy.
func (s *sidecar) serveStatic(w http.ResponseWriter, r *http.Request) bool {
	if s.staticRoot == "" || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		return false
	}
	p := r.URL.Path
	if strings.Contains(p, "\\") || strings.ContainsRune(p, 0) {
		return false
	}
	var rel, cacheControl string
	switch {
	case strings.HasPrefix(p, "/_next/static/"):
		rel = filepath.Join(".next", "static", filepath.FromSlash(strings.TrimPrefix(p, "/_next/static/")))
		// Hashed filenames: immutable for a year, same as Next.js.
		cacheControl = "public, max-age=31536000, immutable"
	case publicAssetAllowed(p):
		rel = filepath.Join("public", filepath.FromSlash(strings.TrimPrefix(p, "/")))
		if p == "/sw.js" {
			cacheControl = "no-cache"
		} else {
			// Matches the icon/logo cache headers Node already sends.
			cacheControl = "public, max-age=86400, stale-while-revalidate=604800"
		}
	default:
		return false
	}
	full := filepath.Join(s.staticRoot, rel)
	// Traversal guard: the resolved path must stay under the root.
	if relToRoot, err := filepath.Rel(s.staticRoot, full); err != nil ||
		relToRoot == ".." || strings.HasPrefix(relToRoot, ".."+string(filepath.Separator)) {
		return false
	}
	st, err := os.Stat(full)
	if err != nil || !st.Mode().IsRegular() {
		return false
	}
	etag := fmt.Sprintf("\"%x-%x\"", st.Size(), st.ModTime().UnixNano())
	h := w.Header()
	h.Set("Cache-Control", cacheControl)
	h.Set("ETag", etag)
	h.Set("X-Static-Served-By", "go-sidecar")
	if match := r.Header.Get("If-None-Match"); match != "" &&
		(match == etag || match == "*" || strings.Contains(match, etag)) {
		w.WriteHeader(http.StatusNotModified)
		return true
	}
	contentType := staticContentType(full)
	h.Set("Content-Type", contentType)

	// Gzip text assets on the fly, cached compressed. Range requests
	// and HEAD keep the plain path (ServeContent / length only).
	if r.Method == http.MethodGet && r.Header.Get("Range") == "" &&
		strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") &&
		compressibleExt(full) && st.Size() >= gzipMinFile && st.Size() <= gzipMaxFile {
		key := full + "|" + etag
		body := s.gz.get(key)
		if body == nil {
			raw, err := os.ReadFile(full)
			if err == nil {
				var buf bytes.Buffer
				zw, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
				_, _ = zw.Write(raw)
				_ = zw.Close()
				if buf.Len() < len(raw) {
					body = buf.Bytes()
					s.gz.put(key, body)
				}
			}
		}
		if body != nil {
			h.Set("Content-Encoding", "gzip")
			h.Add("Vary", "Accept-Encoding")
			h.Set("Content-Length", strconv.Itoa(len(body)))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(body)
			return true
		}
	}

	f, err := os.Open(full)
	if err != nil {
		return false
	}
	defer f.Close()
	if r.Method == http.MethodHead {
		h.Set("Content-Length", strconv.FormatInt(st.Size(), 10))
		h.Set("Last-Modified", st.ModTime().UTC().Format(http.TimeFormat))
		w.WriteHeader(http.StatusOK)
		return true
	}
	// ServeContent handles Range, If-Modified-Since and content length.
	http.ServeContent(w, r, filepath.Base(full), st.ModTime(), f)
	return true
}
