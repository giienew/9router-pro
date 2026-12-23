// Command go-sidecar is an optional hot-path front door for 9Router Pro.
//
// Node stays the brain: auth, quota, combos, prompt injection, provider
// selection and every Pro feature run exactly as before. The sidecar only
// owns the socket work for chat traffic — connection pooling to Node,
// immediate SSE flushing, slow-client backpressure isolation and a
// concurrency guard that sheds load with 503 + Retry-After instead of
// letting a burst pile onto the Node event loop. If the sidecar is not
// running, clients simply use the Node port directly (fallback), and
// nothing about the router changes.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

type config struct {
	listen      string
	upstream    *url.URL
	maxInflight int
	queueWait   time.Duration
}

func envOr(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func loadConfig() (config, error) {
	up, err := url.Parse(envOr("SIDECAR_UPSTREAM", "http://127.0.0.1:20127"))
	if err != nil || up.Host == "" {
		return config{}, fmt.Errorf("invalid SIDECAR_UPSTREAM")
	}
	maxInflight, err := strconv.Atoi(envOr("SIDECAR_MAX_INFLIGHT", "256"))
	if err != nil || maxInflight < 1 {
		return config{}, fmt.Errorf("invalid SIDECAR_MAX_INFLIGHT")
	}
	queueWait, err := time.ParseDuration(envOr("SIDECAR_QUEUE_WAIT", "5s"))
	if err != nil || queueWait < 0 {
		return config{}, fmt.Errorf("invalid SIDECAR_QUEUE_WAIT")
	}
	return config{
		listen:      envOr("SIDECAR_LISTEN", "127.0.0.1:20130"),
		upstream:    up,
		maxInflight: maxInflight,
		queueWait:   queueWait,
	}, nil
}

// hotPaths are the chat endpoints the concurrency guard protects. Every
// other path is proxied untouched so the sidecar can also front the whole
// router when an operator wants a single port.
func isHotPath(p string) bool {
	switch p {
	case "/v1/chat/completions", "/v1/messages", "/v1/responses",
		"/chat/completions", "/messages", "/responses":
		return true
	}
	return strings.HasPrefix(p, "/v1beta/") && strings.Contains(p, ":generateContent") ||
		strings.Contains(p, ":streamGenerateContent")
}

type sidecar struct {
	cfg      config
	proxy    *httputil.ReverseProxy
	sem      chan struct{}
	inflight atomic.Int64
	total    atomic.Uint64
	shed     atomic.Uint64
	errors   atomic.Uint64
}

func newSidecar(cfg config) *sidecar {
	transport := &http.Transport{
		Proxy: nil, // upstream is loopback; never honour proxy env here
		DialContext: (&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:        512,
		MaxIdleConnsPerHost: 512,
		IdleConnTimeout:     90 * time.Second,
		// Streaming bodies must not be buffered or recompressed.
		DisableCompression:    true,
		ResponseHeaderTimeout: 0, // first token can legitimately take minutes
		ExpectContinueTimeout: time.Second,
		ForceAttemptHTTP2:     false, // Node upstream is HTTP/1.1
	}
	s := &sidecar{cfg: cfg, sem: make(chan struct{}, cfg.maxInflight)}
	s.proxy = &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1, // flush every write: SSE tokens leave immediately
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(cfg.upstream)
			r.Out.Host = r.In.Host
			// custom-server.js trusts X-Forwarded-For from a loopback peer,
			// so the real client IP survives the extra hop for rate limits.
			if ip, _, err := net.SplitHostPort(r.In.RemoteAddr); err == nil {
				if prior := r.In.Header.Get("X-Forwarded-For"); prior != "" {
					r.Out.Header.Set("X-Forwarded-For", prior+", "+ip)
				} else {
					r.Out.Header.Set("X-Forwarded-For", ip)
				}
			}
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			s.errors.Add(1)
			if errors.Is(err, context.Canceled) {
				return // client went away; nothing to answer
			}
			log.Printf("upstream error: %v", err)
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After", "2")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":{"message":"9Router Pro upstream unavailable, retry shortly","type":"upstream_unavailable"}}`))
		},
	}
	return s
}

func (s *sidecar) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/healthz":
		s.health(w, r)
		return
	case "/metrics":
		s.metrics(w)
		return
	}
	s.total.Add(1)
	if isHotPath(r.URL.Path) && r.Method == http.MethodPost {
		if !s.acquire(r.Context()) {
			s.shed.Add(1)
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After", "2")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":{"message":"router busy, retry shortly","type":"overloaded"}}`))
			return
		}
		defer func() { <-s.sem; s.inflight.Add(-1) }()
		s.inflight.Add(1)
	}
	s.proxy.ServeHTTP(w, r)
}

func (s *sidecar) acquire(ctx context.Context) bool {
	select {
	case s.sem <- struct{}{}:
		return true
	default:
	}
	if s.cfg.queueWait == 0 {
		return false
	}
	timer := time.NewTimer(s.cfg.queueWait)
	defer timer.Stop()
	select {
	case s.sem <- struct{}{}:
		return true
	case <-timer.C:
		return false
	case <-ctx.Done():
		return false
	}
}

func (s *sidecar) health(w http.ResponseWriter, r *http.Request) {
	// TCP dial only: Node's /api/health is a detail endpoint, and polling
	// it from every health check would load the very loop we protect.
	host := s.cfg.upstream.Host
	if s.cfg.upstream.Port() == "" {
		if s.cfg.upstream.Scheme == "https" {
			host += ":443"
		} else {
			host += ":80"
		}
	}
	conn, err := (&net.Dialer{Timeout: 2 * time.Second}).DialContext(r.Context(), "tcp", host)
	ok := err == nil
	if ok {
		conn.Close()
	}
	w.Header().Set("Content-Type", "application/json")
	if !ok {
		w.WriteHeader(http.StatusBadGateway)
	}
	_ = json.NewEncoder(w).Encode(map[string]any{
		"sidecar": "ok", "upstream": ok, "inflight": s.inflight.Load(),
	})
}

func (s *sidecar) metrics(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"inflight": s.inflight.Load(),
		"total":    s.total.Load(),
		"shed":     s.shed.Load(),
		"errors":   s.errors.Load(),
		"max":      s.cfg.maxInflight,
	})
}

func main() {
	cfg, err := loadConfig()
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{
		Addr:              cfg.listen,
		Handler:           newSidecar(cfg),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		// No WriteTimeout: long streams are the whole point.
	}
	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
		<-sig
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()
	log.Printf("go-sidecar listening on %s -> %s (max inflight %d)",
		cfg.listen, cfg.upstream, cfg.maxInflight)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
