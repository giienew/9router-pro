package main

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// /v1/models cache (Fase A). The models list is per-API-key (restrict
// access filters it) and IP-blocklist gated in Node, so a shared cache
// entry would leak one buyer's catalog to another. The cache key is
// therefore a SHA-256 of the caller's credentials (Authorization +
// x-api-key + auth cookie) plus the client IP and the cross-instance
// fetch flag — raw keys are never stored or logged. Only 200 JSON
// responses are cached, for a short TTL (default 30s, 0 disables);
// auth failures (401/403) always come fresh from Node, so a revoked
// key or a newly blocked IP is honoured within one TTL at worst.
// Stale-if-error: a network failure or 502/503/504 from Node serves
// an entry up to 5 minutes old instead of an error.

const (
	modelsCacheMaxEntries = 256
	modelsCacheMaxBytes   = 32 << 20
	modelsCacheMaxBody    = 8 << 20
	modelsStaleWindow     = 5 * time.Minute
)

type modelsEntry struct {
	header http.Header
	body   []byte
	at     time.Time
}

type modelsCache struct {
	mu       sync.Mutex
	entries  map[string]*modelsEntry
	order    []string // insertion order for FIFO eviction
	bytes    int
	inflight map[string]chan struct{}
}

func newModelsCache() *modelsCache {
	return &modelsCache{
		entries:  make(map[string]*modelsEntry),
		inflight: make(map[string]chan struct{}),
	}
}

func (c *modelsCache) get(key string) *modelsEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.entries[key]
}

func (c *modelsCache) put(key string, e *modelsEntry) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if old, ok := c.entries[key]; ok {
		c.bytes -= len(old.body)
	} else {
		c.order = append(c.order, key)
	}
	c.entries[key] = e
	c.bytes += len(e.body)
	for len(c.order) > 0 && (len(c.entries) > modelsCacheMaxEntries || c.bytes > modelsCacheMaxBytes) {
		victim := c.order[0]
		c.order = c.order[1:]
		if victim == key {
			continue
		}
		if old, ok := c.entries[victim]; ok {
			c.bytes -= len(old.body)
			delete(c.entries, victim)
		}
	}
}

// modelsCacheKey partitions by caller identity without storing it.
func modelsCacheKey(r *http.Request) string {
	ip := r.Header.Get("CF-Connecting-IP")
	if ip == "" {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			ip = strings.TrimSpace(strings.Split(xff, ",")[0])
		}
	}
	if ip == "" {
		ip, _, _ = net.SplitHostPort(r.RemoteAddr)
	}
	cookie := ""
	if c, err := r.Cookie("auth_token"); err == nil {
		cookie = c.Value
	}
	h := sha256.New()
	for _, part := range []string{
		r.Header.Get("Authorization"),
		r.Header.Get("x-api-key"),
		cookie,
		ip,
		r.Header.Get("x-9r-internal-models-fetch"),
		r.URL.RawQuery,
	} {
		h.Write([]byte(part))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func writeModelsEntry(w http.ResponseWriter, e *modelsEntry, cacheState string) {
	h := w.Header()
	for k, vs := range e.header {
		switch http.CanonicalHeaderKey(k) {
		case "Content-Length", "Connection", "Set-Cookie", "Transfer-Encoding":
			continue
		}
		for _, v := range vs {
			h.Add(k, v)
		}
	}
	h.Set("Content-Length", strconv.Itoa(len(e.body)))
	h.Set("X-9Router-Cache", cacheState)
	h.Set("Age", strconv.Itoa(int(time.Since(e.at).Seconds())))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(e.body)
}

// serveModels answers GET /v1/models from cache when fresh, otherwise
// fetches from Node (singleflight per cache key) and caches a 200.
// Returns false only when the cache is disabled, so the caller falls
// through to the plain proxy path.
func (s *sidecar) serveModels(w http.ResponseWriter, r *http.Request) bool {
	if s.cfg.modelsTTL <= 0 || r.Method != http.MethodGet || r.URL.Path != "/v1/models" {
		return false
	}
	key := modelsCacheKey(r)
	for {
		if e := s.models.get(key); e != nil && time.Since(e.at) < s.cfg.modelsTTL {
			writeModelsEntry(w, e, "HIT")
			return true
		}
		// Singleflight: one fetcher per key, the rest wait and re-read.
		s.models.mu.Lock()
		if wait, ok := s.models.inflight[key]; ok {
			s.models.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-r.Context().Done():
				return true
			}
		}
		done := make(chan struct{})
		s.models.inflight[key] = done
		s.models.mu.Unlock()
		defer func() {
			s.models.mu.Lock()
			delete(s.models.inflight, key)
			s.models.mu.Unlock()
			close(done)
		}()
		break
	}

	if err := s.ensureNode(r.Context()); err != nil {
		if e := s.models.get(key); e != nil && time.Since(e.at) < modelsStaleWindow {
			writeModelsEntry(w, e, "STALE")
			return true
		}
		return false // let the proxy path produce the wake error
	}

	upstream := *s.cfg.upstream
	upstream.Path = "/v1/models"
	upstream.RawQuery = r.URL.RawQuery
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, upstream.String(), nil)
	if err != nil {
		return false
	}
	req.Header = r.Header.Clone()
	req.Host = r.Host
	if ip, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		if prior := r.Header.Get("X-Forwarded-For"); prior != "" {
			req.Header.Set("X-Forwarded-For", prior+", "+ip)
		} else {
			req.Header.Set("X-Forwarded-For", ip)
		}
	}
	resp, err := s.transport.RoundTrip(req)
	if err != nil {
		if e := s.models.get(key); e != nil && time.Since(e.at) < modelsStaleWindow {
			writeModelsEntry(w, e, "STALE")
			return true
		}
		return false // proxy path will surface the upstream error
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, modelsCacheMaxBody+1))
	if err != nil {
		return false
	}
	if (resp.StatusCode == http.StatusBadGateway ||
		resp.StatusCode == http.StatusServiceUnavailable ||
		resp.StatusCode == http.StatusGatewayTimeout) &&
		len(body) <= modelsCacheMaxBody {
		if e := s.models.get(key); e != nil && time.Since(e.at) < modelsStaleWindow {
			writeModelsEntry(w, e, "STALE")
			return true
		}
	}
	if resp.StatusCode == http.StatusOK && len(body) <= modelsCacheMaxBody &&
		strings.Contains(resp.Header.Get("Content-Type"), "json") &&
		resp.Header.Get("Set-Cookie") == "" {
		entry := &modelsEntry{header: resp.Header.Clone(), body: body, at: time.Now()}
		s.models.put(key, entry)
		writeModelsEntry(w, entry, "MISS")
		return true
	}
	// Non-cacheable (401/403/5xx/oversized): relay exactly as Node sent.
	h := w.Header()
	for k, vs := range resp.Header {
		if http.CanonicalHeaderKey(k) == "Content-Length" {
			continue
		}
		for _, v := range vs {
			h.Add(k, v)
		}
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	h.Set("X-9Router-Cache", "BYPASS")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(body)
	return true
}
