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
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

type config struct {
	listen      string
	upstream    *url.URL
	maxInflight int
	queueWait   time.Duration
	// Idle-sleep supervisor (opt-in): when nodeCmd is set the sidecar
	// spawns Node on the first request and stops it after idleTimeout
	// with zero requests in flight, so idle RAM is the sidecar alone
	// (~10MB) instead of Node+sidecar. Cold start costs one Node boot
	// (~1-2s) on the waking request. Background token refresh pauses
	// while asleep and resumes on wake; in-memory sticky state resets.
	staticDir    string
	modelsTTL    time.Duration
	nodeCmd      string
	nodeDir      string
	idleTimeout  time.Duration
	startTimeout time.Duration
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
	idleTimeout, err := time.ParseDuration(envOr("SIDECAR_IDLE_TIMEOUT", "0s"))
	if err != nil || idleTimeout < 0 {
		return config{}, fmt.Errorf("invalid SIDECAR_IDLE_TIMEOUT")
	}
	startTimeout, err := time.ParseDuration(envOr("SIDECAR_NODE_START_TIMEOUT", "30s"))
	if err != nil || startTimeout <= 0 {
		return config{}, fmt.Errorf("invalid SIDECAR_NODE_START_TIMEOUT")
	}
	modelsTTL, err := time.ParseDuration(envOr("SIDECAR_MODELS_CACHE_TTL", "30s"))
	if err != nil || modelsTTL < 0 {
		return config{}, fmt.Errorf("invalid SIDECAR_MODELS_CACHE_TTL")
	}
	return config{
		listen:       envOr("SIDECAR_LISTEN", "127.0.0.1:20130"),
		upstream:     up,
		maxInflight:  maxInflight,
		queueWait:    queueWait,
		staticDir:    envOr("SIDECAR_STATIC_DIR", ""),
		modelsTTL:    modelsTTL,
		nodeCmd:      envOr("SIDECAR_NODE_CMD", ""),
		nodeDir:      envOr("SIDECAR_NODE_DIR", ""),
		idleTimeout:  idleTimeout,
		startTimeout: startTimeout,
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
	cfg        config
	proxy      *httputil.ReverseProxy
	transport  *http.Transport
	staticRoot string
	gz         *gzipCache
	models     *modelsCache
	sem        chan struct{}
	inflight   atomic.Int64
	total      atomic.Uint64
	shed       atomic.Uint64
	errors     atomic.Uint64
	started    time.Time

	// Prometheus counters. Labels are fixed enums (route group x status
	// class) so cardinality never grows with models, keys or paths.
	metricsMu  sync.Mutex
	reqCounts  map[string]uint64
	durBuckets [len(durationBuckets)]uint64
	durSum     float64
	durCount   uint64

	// supervisor state (only used when cfg.nodeCmd != "")
	wakeMu     sync.Mutex
	mu         sync.Mutex
	cmd        *exec.Cmd
	cmdDone    chan struct{}
	activeReq  atomic.Int64
	lastActive atomic.Int64 // unix nano
	spawns     atomic.Uint64
}

func (s *sidecar) managed() bool { return s.cfg.nodeCmd != "" }

func (s *sidecar) nodeRunning() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cmd == nil || s.cmdDone == nil {
		return false
	}
	select {
	case <-s.cmdDone:
		return false
	default:
		return true
	}
}

func (s *sidecar) upstreamHost() string {
	host := s.cfg.upstream.Host
	if s.cfg.upstream.Port() == "" {
		if s.cfg.upstream.Scheme == "https" {
			host += ":443"
		} else {
			host += ":80"
		}
	}
	return host
}

// ensureNode wakes Node if the supervisor owns it and it is asleep.
// Serialized so a burst of waking requests spawns exactly one Node.
func (s *sidecar) ensureNode(ctx context.Context) error {
	if !s.managed() || s.nodeRunning() {
		return nil
	}
	s.wakeMu.Lock()
	defer s.wakeMu.Unlock()
	if s.nodeRunning() {
		return nil
	}
	cmd := exec.Command("sh", "-c", s.cfg.nodeCmd)
	cmd.Dir = s.cfg.nodeDir
	cmd.Env = os.Environ()
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan struct{})
	s.mu.Lock()
	s.cmd = cmd
	s.cmdDone = done
	s.mu.Unlock()
	s.spawns.Add(1)
	go func() {
		_ = cmd.Wait()
		close(done)
	}()
	log.Printf("supervisor: node spawned (pid %d), waiting for %s", cmd.Process.Pid, s.upstreamHost())
	deadline := time.Now().Add(s.cfg.startTimeout)
	for time.Now().Before(deadline) {
		select {
		case <-done:
			return fmt.Errorf("node exited during startup")
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		conn, err := (&net.Dialer{Timeout: time.Second}).DialContext(ctx, "tcp", s.upstreamHost())
		if err == nil {
			conn.Close()
			log.Printf("supervisor: node ready")
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return fmt.Errorf("node did not become ready within %s", s.cfg.startTimeout)
}

// stopNode SIGTERMs the Node process group, escalating to SIGKILL.
func (s *sidecar) stopNode(reason string) {
	// Serialize with ensureNode so a wake arriving mid-stop spawns a
	// fresh Node after the old one is gone, never against a dying port.
	s.wakeMu.Lock()
	defer s.wakeMu.Unlock()
	s.mu.Lock()
	cmd, done := s.cmd, s.cmdDone
	s.mu.Unlock()
	if cmd == nil || cmd.Process == nil {
		return
	}
	select {
	case <-done:
		return
	default:
	}
	log.Printf("supervisor: stopping node (%s)", reason)
	_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		<-done
	}
}

// reapLoop sleeps Node after idleTimeout with zero requests in flight.
func (s *sidecar) reapLoop() {
	if !s.managed() || s.cfg.idleTimeout <= 0 {
		return
	}
	tick := s.cfg.idleTimeout / 4
	if tick > 10*time.Second {
		tick = 10 * time.Second
	}
	if tick < time.Second {
		tick = time.Second
	}
	for range time.Tick(tick) {
		if s.activeReq.Load() > 0 || !s.nodeRunning() {
			continue
		}
		idle := time.Since(time.Unix(0, s.lastActive.Load()))
		if idle >= s.cfg.idleTimeout {
			s.stopNode(fmt.Sprintf("idle %s", idle.Round(time.Second)))
		}
	}
}

func newSidecar(cfg config) *sidecar {
	transport := &http.Transport{
		Proxy: nil, // upstream is loopback; never honour proxy env here
		DialContext: newDNSCacheDialer(&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:        512,
		MaxIdleConnsPerHost: 512,
		IdleConnTimeout:     120 * time.Second,
		// Streaming bodies must not be buffered or recompressed.
		DisableCompression:    true,
		ResponseHeaderTimeout: 0, // first token can legitimately take minutes
		ExpectContinueTimeout: time.Second,
		// HTTP/2 only negotiates over TLS ALPN, so this is inert for
		// the normal http:// loopback Node and a win for an https
		// upstream. TLS sessions resume from the client cache.
		ForceAttemptHTTP2: true,
		TLSClientConfig: &tls.Config{
			MinVersion:         tls.VersionTLS12,
			ClientSessionCache: tls.NewLRUClientSessionCache(128),
		},
		TLSHandshakeTimeout: 10 * time.Second,
	}
	s := &sidecar{
		cfg: cfg, transport: transport,
		staticRoot: resolveStaticRoot(cfg.staticDir),
		gz:         &gzipCache{},
		models:     newModelsCache(),
		sem:        make(chan struct{}, cfg.maxInflight),
		started:    time.Now(),
		reqCounts:  make(map[string]uint64),
	}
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

// localOnly reports whether a request reached the sidecar directly on
// loopback instead of through the public tunnel/reverse proxy. Tunnel
// peers are also loopback, but they always carry forwarding headers
// (X-Forwarded-For / CF-Connecting-IP) that a local curl never sends —
// so /healthz and /metrics stay local even when the sidecar fronts the
// whole router on the public hostname.
func localOnly(r *http.Request) bool {
	if r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("CF-Connecting-IP") != "" {
		return false
	}
	ip, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return false
	}
	parsed := net.ParseIP(ip)
	return parsed != nil && parsed.IsLoopback()
}

func (s *sidecar) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/healthz":
		if localOnly(r) {
			s.health(w, r)
			return
		}
	case "/metrics":
		if localOnly(r) {
			s.metrics(w, r)
			return
		}
	}
	start := time.Now()
	sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
	w = sw
	defer func() { s.recordRequest(r.URL.Path, sw.status, time.Since(start)) }()
	s.total.Add(1)
	// Fase A fast paths: static assets and a fresh /v1/models cache
	// entry answer from Go alone — no Node wake, no concurrency slot,
	// and lastActive is untouched so idle-sleep still engages.
	if s.serveStatic(w, r) {
		return
	}
	if r.Method == http.MethodGet && r.URL.Path == "/v1/models" && s.cfg.modelsTTL > 0 {
		if e := s.models.get(modelsCacheKey(r)); e != nil && time.Since(e.at) < s.cfg.modelsTTL {
			writeModelsEntry(w, e, "HIT")
			return
		}
		s.activeReq.Add(1)
		defer s.activeReq.Add(-1)
		if s.serveModels(w, r) {
			return
		}
	}
	s.activeReq.Add(1)
	s.lastActive.Store(time.Now().UnixNano())
	defer func() {
		s.activeReq.Add(-1)
		s.lastActive.Store(time.Now().UnixNano())
	}()
	if err := s.ensureNode(r.Context()); err != nil {
		s.errors.Add(1)
		log.Printf("supervisor: wake failed: %v", err)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Retry-After", "2")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"error":{"message":"9Router Pro is waking up, retry shortly","type":"upstream_unavailable"}}`))
		return
	}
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
	// Managed + asleep is a healthy state (next request wakes Node);
	// failing health here would restart-loop the container.
	if !ok && !s.managed() {
		w.WriteHeader(http.StatusBadGateway)
	}
	node := "external"
	if s.managed() {
		node = "asleep"
		if s.nodeRunning() {
			node = "running"
		}
	}
	_ = json.NewEncoder(w).Encode(map[string]any{
		"sidecar": "ok", "upstream": ok, "inflight": s.inflight.Load(), "node": node,
	})
}

// durationBuckets are histogram upper bounds in seconds. Chat streams
// legitimately run minutes, so the tail buckets are wide.
var durationBuckets = [...]float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60}

type statusWriter struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (w *statusWriter) WriteHeader(code int) {
	if !w.wrote {
		w.status = code
		w.wrote = true
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if !w.wrote {
		w.wrote = true
	}
	return w.ResponseWriter.Write(b)
}

// Flush keeps SSE immediate through the wrapper; Unwrap lets
// http.ResponseController reach the real writer.
func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func routeGroup(path string) string {
	switch {
	case isHotPath(path):
		return "chat"
	case strings.HasSuffix(path, "/models") || path == "/v1/models":
		return "models"
	case strings.HasPrefix(path, "/api/"):
		return "api"
	case strings.HasPrefix(path, "/dashboard"):
		return "dashboard"
	case strings.HasPrefix(path, "/_next/static/"):
		return "static"
	default:
		return "other"
	}
}

func (s *sidecar) recordRequest(path string, status int, dur time.Duration) {
	key := routeGroup(path) + "|" + strconv.Itoa(status/100) + "xx"
	secs := dur.Seconds()
	s.metricsMu.Lock()
	s.reqCounts[key]++
	for i, bound := range durationBuckets {
		if secs <= bound {
			s.durBuckets[i]++
		}
	}
	s.durSum += secs
	s.durCount++
	s.metricsMu.Unlock()
}

// metrics serves Prometheus text by default; ?format=json keeps the
// original small JSON shape for scripts that already parse it.
func (s *sidecar) metrics(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("format") == "json" {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"inflight":     s.inflight.Load(),
			"total":        s.total.Load(),
			"shed":         s.shed.Load(),
			"errors":       s.errors.Load(),
			"max":          s.cfg.maxInflight,
			"node_running": s.nodeRunning(),
			"node_spawns":  s.spawns.Load(),
		})
		return
	}
	s.metricsMu.Lock()
	counts := make(map[string]uint64, len(s.reqCounts))
	for k, v := range s.reqCounts {
		counts[k] = v
	}
	buckets := s.durBuckets
	durSum, durCount := s.durSum, s.durCount
	s.metricsMu.Unlock()

	nodeRunning := 0
	if s.nodeRunning() {
		nodeRunning = 1
	}
	var b strings.Builder
	b.WriteString("# HELP ninerouter_sidecar_up 1 when the Go sidecar is serving.\n# TYPE ninerouter_sidecar_up gauge\nninerouter_sidecar_up 1\n")
	fmt.Fprintf(&b, "# HELP ninerouter_sidecar_uptime_seconds Seconds since the sidecar started.\n# TYPE ninerouter_sidecar_uptime_seconds gauge\nninerouter_sidecar_uptime_seconds %g\n", time.Since(s.started).Seconds())
	fmt.Fprintf(&b, "# HELP ninerouter_sidecar_inflight Hot-path requests currently holding a concurrency slot.\n# TYPE ninerouter_sidecar_inflight gauge\nninerouter_sidecar_inflight %d\n", s.inflight.Load())
	fmt.Fprintf(&b, "# HELP ninerouter_sidecar_max_inflight Configured concurrency guard limit.\n# TYPE ninerouter_sidecar_max_inflight gauge\nninerouter_sidecar_max_inflight %d\n", s.cfg.maxInflight)
	fmt.Fprintf(&b, "# HELP ninerouter_sidecar_requests_total Proxied requests by route group and status class.\n# TYPE ninerouter_sidecar_requests_total counter\n")
	for _, route := range []string{"chat", "models", "api", "dashboard", "static", "other"} {
		for _, class := range []string{"2xx", "3xx", "4xx", "5xx"} {
			fmt.Fprintf(&b, "ninerouter_sidecar_requests_total{route=%q,status_class=%q} %d\n", route, class, counts[route+"|"+class])
		}
	}
	fmt.Fprintf(&b, "# HELP ninerouter_sidecar_shed_total Hot-path requests shed with 503 by the concurrency guard.\n# TYPE ninerouter_sidecar_shed_total counter\nninerouter_sidecar_shed_total %d\n", s.shed.Load())
	fmt.Fprintf(&b, "# HELP ninerouter_sidecar_upstream_errors_total Upstream proxy errors.\n# TYPE ninerouter_sidecar_upstream_errors_total counter\nninerouter_sidecar_upstream_errors_total %d\n", s.errors.Load())
	fmt.Fprintf(&b, "# HELP ninerouter_sidecar_node_running 1 when the supervised Node process is running.\n# TYPE ninerouter_sidecar_node_running gauge\nninerouter_sidecar_node_running %d\n", nodeRunning)
	fmt.Fprintf(&b, "# HELP ninerouter_sidecar_node_spawns_total Node spawns by the idle-sleep supervisor.\n# TYPE ninerouter_sidecar_node_spawns_total counter\nninerouter_sidecar_node_spawns_total %d\n", s.spawns.Load())
	b.WriteString("# HELP ninerouter_sidecar_request_duration_seconds Proxied request duration.\n# TYPE ninerouter_sidecar_request_duration_seconds histogram\n")
	for i, bound := range durationBuckets {
		fmt.Fprintf(&b, "ninerouter_sidecar_request_duration_seconds_bucket{le=%q} %d\n", strconv.FormatFloat(bound, 'g', -1, 64), buckets[i])
	}
	fmt.Fprintf(&b, "ninerouter_sidecar_request_duration_seconds_bucket{le=\"+Inf\"} %d\n", durCount)
	fmt.Fprintf(&b, "ninerouter_sidecar_request_duration_seconds_sum %g\nninerouter_sidecar_request_duration_seconds_count %d\n", durSum, durCount)
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	_, _ = w.Write([]byte(b.String()))
}

func main() {
	// Soft heap cap: the sidecar should stay ~10MB RSS, not grow with
	// burst buffers. Override with SIDECAR_MEM_LIMIT_MB (0 = Go default).
	if mb, err := strconv.Atoi(envOr("SIDECAR_MEM_LIMIT_MB", "64")); err == nil && mb > 0 {
		debug.SetMemoryLimit(int64(mb) << 20)
	}
	// Optional GC tuning (SIDECAR_GOGC, e.g. 50 = collect earlier,
	// smaller heap, slightly more CPU). Unset keeps the Go default.
	if pct, err := strconv.Atoi(envOr("SIDECAR_GOGC", "")); err == nil && pct > 0 {
		debug.SetGCPercent(pct)
	}
	cfg, err := loadConfig()
	if err != nil {
		log.Fatal(err)
	}
	sc := newSidecar(cfg)
	sc.lastActive.Store(time.Now().UnixNano())
	go sc.reapLoop()
	srv := &http.Server{
		Addr:              cfg.listen,
		Handler:           sc,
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
		sc.stopNode("sidecar shutdown")
	}()
	log.Printf("go-sidecar listening on %s -> %s (max inflight %d, static root %q, models cache %s)",
		cfg.listen, cfg.upstream, cfg.maxInflight, sc.staticRoot, cfg.modelsTTL)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
