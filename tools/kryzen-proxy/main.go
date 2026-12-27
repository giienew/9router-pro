// Command kryzen-proxy is the Kryzen Team Free community supply proxy,
// rewritten in Go (Fase A) with exact behaviour parity to server.mjs,
// which stays in this directory as the rollback. It holds the donated
// upstream base URL + API key in server environment ONLY (.env next to
// the binary, mode 600, never committed), so the 9Router Pro code that
// ships to users contains no supply credential at all. Abuse is
// bounded here: per-IP rate limit, per-IP daily request + token caps,
// a global daily token cap, in-flight reservations, and an optional
// per-IP blocklist. Direct loopback callers (same-box router, no proxy
// headers) skip the per-IP caps but still count toward the global cap.
// Counters persist in state.json (same format as the Node version) so
// a restart does not reset the daily caps. Rotating the supply key =
// edit .env + restart. The key is scrubbed from every relayed body,
// including split across streaming chunk boundaries.
//
// Env: see README.md. Invalid numeric values fall back to defaults —
// a typo must never turn a cap into NaN/unlimited.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxBodyBytes        = 8 * 1024 * 1024
	upstreamTimeout     = 180 * time.Second
	reserveOutputTokens = 4096
	reserveMaxTokens    = 262144
	errorBufferMax      = 1024 * 1024
)

type config struct {
	upstream      string
	upstreamKey   string
	port          int
	rpm           int64
	ipDayReq      int64
	ipDayTokens   int64
	dayTokens     int64
	maxInflight   int
	maxInflightIP int
	trustXFF      bool
	blocked       map[string]bool
	statePath     string
	memLimitMB    int
}

// parseLimit mirrors server.mjs: unset/empty/invalid/out-of-range all
// fall back to the default instead of disabling the cap.
func parseLimit(raw string, fallback, min, max int64) int64 {
	if strings.TrimSpace(raw) == "" {
		return fallback
	}
	n, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil || n < float64(min) || n > float64(max) {
		return fallback
	}
	return int64(n)
}

func envLimit(name string, fallback, min, max int64) int64 {
	raw := os.Getenv(name)
	value := parseLimit(raw, fallback, min, max)
	if strings.TrimSpace(raw) != "" && value == fallback {
		if n, err := strconv.ParseFloat(strings.TrimSpace(raw), 64); err != nil || int64(n) != fallback {
			log.Printf("kryzen-proxy: invalid %s, using default %d", name, fallback)
		}
	}
	return value
}

// loadDotEnv reads KEY=value lines from dir/.env without overriding
// the real environment, so the secret never appears in process
// listings. Returns the directory the .env was found in ("" if none).
func loadDotEnv(dirs []string) string {
	for _, dir := range dirs {
		f, err := os.Open(filepath.Join(dir, ".env"))
		if err != nil {
			continue
		}
		scanner := bufio.NewScanner(f)
		for scanner.Scan() {
			line := scanner.Text()
			eq := strings.Index(line, "=")
			if eq <= 0 {
				continue
			}
			key := strings.TrimSpace(line[:eq])
			if key == "" || strings.ContainsAny(key, " \t") {
				continue
			}
			if _, present := os.LookupEnv(key); !present {
				os.Setenv(key, strings.TrimSpace(line[eq+1:]))
			}
		}
		f.Close()
		return dir
	}
	return ""
}

func loadConfig() (config, error) {
	exeDir := ""
	if exe, err := os.Executable(); err == nil {
		exeDir = filepath.Dir(exe)
	}
	cwd, _ := os.Getwd()
	envDir := loadDotEnv([]string{exeDir, cwd})
	baseDir := envDir
	if baseDir == "" {
		baseDir = exeDir
	}
	if baseDir == "" {
		baseDir = cwd
	}
	cfg := config{
		upstream:      strings.TrimRight(os.Getenv("KRYZEN_UPSTREAM_BASE_URL"), "/"),
		upstreamKey:   os.Getenv("KRYZEN_UPSTREAM_API_KEY"),
		port:          int(envLimit("PORT", 20129, 1, 65535)),
		rpm:           envLimit("KRYZEN_PROXY_RPM", 30, 1, 1<<62),
		ipDayReq:      envLimit("KRYZEN_PROXY_IP_DAY_REQ", 1000, 1, 1<<62),
		ipDayTokens:   envLimit("KRYZEN_PROXY_IP_DAY_TOKENS", 10_000_000, 1, 1<<62),
		// Global cap defaults to unlimited: the supplier controls quota on
		// their own router; a second cap here cuts supply before theirs.
		// Set KRYZEN_PROXY_DAY_TOKENS to re-enable a global daily cap.
		dayTokens:     envLimit("KRYZEN_PROXY_DAY_TOKENS", 1<<62, 1, 1<<62),
		maxInflight:   int(envLimit("KRYZEN_PROXY_MAX_INFLIGHT", 64, 1, 1<<62)),
		maxInflightIP: int(envLimit("KRYZEN_PROXY_MAX_INFLIGHT_IP", 8, 1, 1<<62)),
		trustXFF:      regexp.MustCompile(`(?i)^(1|true|yes)$`).MatchString(os.Getenv("KRYZEN_PROXY_TRUST_XFF")),
		blocked:       map[string]bool{},
		statePath:     os.Getenv("KRYZEN_PROXY_STATE"),
		memLimitMB:    int(envLimit("KRYZEN_PROXY_MEM_LIMIT_MB", 64, 0, 1<<62)),
	}
	for _, ip := range strings.Split(os.Getenv("KRYZEN_PROXY_BLOCKED_IPS"), ",") {
		if ip = strings.TrimSpace(ip); ip != "" {
			cfg.blocked[ip] = true
		}
	}
	if cfg.statePath == "" {
		cfg.statePath = filepath.Join(baseDir, "state.json")
	}
	if cfg.upstream == "" || cfg.upstreamKey == "" {
		return config{}, errors.New("KRYZEN_UPSTREAM_BASE_URL and KRYZEN_UPSTREAM_API_KEY are required")
	}
	return cfg, nil
}

// --- counters (state.json format identical to server.mjs) ---------------

type ipBucket struct {
	Minute      int64 `json:"minute"`
	MinuteStart int64 `json:"minuteStart"` // ms epoch, as in server.mjs
	DayReq      int64 `json:"dayReq"`
	DayTokens   int64 `json:"dayTokens"`
}

type proxyState struct {
	Day          string               `json:"day"`
	GlobalTokens int64                `json:"globalTokens"`
	IPs          map[string]*ipBucket `json:"ips"`
}

type inflightEntry struct {
	count  int
	tokens int64
}

type cachedResponse struct {
	at          time.Time
	status      int
	body        []byte
	contentType string
}

type server struct {
	cfg    config
	client *http.Client
	now    func() time.Time

	mu            sync.Mutex
	state         proxyState
	inflightTotal int
	inflightByIP  map[string]*inflightEntry
	saveTimer     *time.Timer

	cacheMu sync.Mutex
	cache   map[string]*cachedResponse
}

func todayUTC(now time.Time) string { return now.UTC().Format("2006-01-02") }

func newServer(cfg config) *server {
	s := &server{
		cfg:          cfg,
		now:          time.Now,
		inflightByIP: map[string]*inflightEntry{},
		cache:        map[string]*cachedResponse{},
	}
	s.state = proxyState{Day: todayUTC(s.now()), IPs: map[string]*ipBucket{}}
	if raw, err := os.ReadFile(cfg.statePath); err == nil {
		var saved proxyState
		if json.Unmarshal(raw, &saved) == nil && saved.Day == s.state.Day && saved.IPs != nil {
			s.state = saved
		}
	}
	transport := &http.Transport{
		Proxy: nil, // supply upstream is direct; never honour proxy env
		DialContext: newDNSCacheDialer(&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:        128,
		MaxIdleConnsPerHost: 64,
		IdleConnTimeout:     90 * time.Second,
		DisableCompression:  true,
		ForceAttemptHTTP2:   true,
		TLSClientConfig: &tls.Config{
			MinVersion:         tls.VersionTLS12,
			ClientSessionCache: tls.NewLRUClientSessionCache(128),
		},
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: time.Second,
		// No ResponseHeaderTimeout: first token can take a while; the
		// per-request context (180s chat / 30s models) bounds it.
	}
	s.client = &http.Client{Transport: transport}
	return s
}

// scheduleSaveLocked debounces state writes (1s), mode 600, atomic
// via tmp+rename so a crash cannot corrupt the counters file.
func (s *server) scheduleSaveLocked() {
	if s.saveTimer != nil {
		return
	}
	s.saveTimer = time.AfterFunc(time.Second, func() {
		s.mu.Lock()
		s.saveTimer = nil
		raw, err := json.Marshal(s.state)
		s.mu.Unlock()
		if err != nil {
			return
		}
		tmp := s.cfg.statePath + ".tmp"
		if os.WriteFile(tmp, raw, 0o600) == nil {
			_ = os.Rename(tmp, s.cfg.statePath)
		}
	})
}

func (s *server) flushState() {
	s.mu.Lock()
	if s.saveTimer != nil {
		s.saveTimer.Stop()
		s.saveTimer = nil
	}
	raw, err := json.Marshal(s.state)
	s.mu.Unlock()
	if err == nil {
		tmp := s.cfg.statePath + ".tmp"
		if os.WriteFile(tmp, raw, 0o600) == nil {
			_ = os.Rename(tmp, s.cfg.statePath)
		}
	}
}

func (s *server) rollDayLocked() {
	if s.state.Day != todayUTC(s.now()) {
		s.state = proxyState{Day: todayUTC(s.now()), IPs: map[string]*ipBucket{}}
		s.scheduleSaveLocked()
	}
}

func (s *server) bucketLocked(ip string) *ipBucket {
	s.rollDayLocked()
	b, ok := s.state.IPs[ip]
	if !ok {
		b = &ipBucket{}
		s.state.IPs[ip] = b
	}
	return b
}

func exceedsCap(used, reserved, cap int64) bool {
	return used >= cap || used+reserved > cap
}

type admission struct {
	srv     *server
	ip      string
	reserve int64
	once    sync.Once
}

func (a *admission) release(actualTokens int64) {
	a.once.Do(func() {
		s := a.srv
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.inflightTotal > 0 {
			s.inflightTotal--
		}
		if cur, ok := s.inflightByIP[a.ip]; ok {
			cur.count--
			cur.tokens -= a.reserve
			if cur.count <= 0 && cur.tokens <= 0 {
				delete(s.inflightByIP, a.ip)
			} else {
				if cur.count < 0 {
					cur.count = 0
				}
				if cur.tokens < 0 {
					cur.tokens = 0
				}
			}
		}
		if actualTokens > 0 {
			s.bucketLocked(a.ip).DayTokens += actualTokens
			s.state.GlobalTokens += actualTokens
			s.scheduleSaveLocked()
		}
	})
}

// acquireLimits admits one chat request or returns an error kind.
// Loopback-direct callers skip per-IP caps (they aggregate all local
// users) but keep blocklist, global cap and global concurrency.
func (s *server) acquireLimits(ip string, loopbackDirect bool, reserveTokens int64) (*admission, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cfg.blocked[ip] {
		return nil, "blocked"
	}
	s.rollDayLocked()
	reserve := reserveTokens
	if reserve < 0 {
		reserve = 0
	}
	var mineTokens int64
	var mineCount int
	if mine, ok := s.inflightByIP[ip]; ok {
		mineTokens, mineCount = mine.tokens, mine.count
	}
	var globalReserved int64
	for _, e := range s.inflightByIP {
		globalReserved += e.tokens
	}
	if exceedsCap(s.state.GlobalTokens, globalReserved+reserve, s.cfg.dayTokens) {
		return nil, "global-day-tokens"
	}
	if s.inflightTotal >= s.cfg.maxInflight {
		return nil, "concurrency"
	}
	if !loopbackDirect {
		bucket := s.bucketLocked(ip)
		nowMs := s.now().UnixMilli()
		if nowMs-bucket.MinuteStart >= 60_000 {
			bucket.Minute = 0
			bucket.MinuteStart = nowMs
		}
		if bucket.Minute >= s.cfg.rpm {
			return nil, "rate"
		}
		if bucket.DayReq >= s.cfg.ipDayReq {
			return nil, "ip-day-req"
		}
		if exceedsCap(bucket.DayTokens, mineTokens+reserve, s.cfg.ipDayTokens) {
			return nil, "ip-day-tokens"
		}
		if mineCount >= s.cfg.maxInflightIP {
			return nil, "concurrency"
		}
		bucket.Minute++
		bucket.DayReq++
		s.scheduleSaveLocked()
	}
	s.inflightTotal++
	entry, ok := s.inflightByIP[ip]
	if !ok {
		entry = &inflightEntry{}
		s.inflightByIP[ip] = entry
	}
	entry.count++
	entry.tokens += reserve
	return &admission{srv: s, ip: ip, reserve: reserve}, ""
}

func estimateReserve(contentLength int64) int64 {
	promptTokens := int64(reserveOutputTokens)
	if contentLength > 0 {
		promptTokens = (contentLength + 3) / 4
	}
	reserve := promptTokens + reserveOutputTokens
	if reserve > reserveMaxTokens {
		reserve = reserveMaxTokens
	}
	return reserve
}

// --- client IP ------------------------------------------------------------

func (s *server) clientIP(r *http.Request) string {
	// Behind cloudflared, CF-Connecting-IP is set by the Cloudflare
	// edge and cannot be spoofed through the tunnel. XFF is honoured
	// only with KRYZEN_PROXY_TRUST_XFF=1. Values must parse as IPs.
	if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" && net.ParseIP(cf) != nil {
		return cf
	}
	if s.cfg.trustXFF {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			first := strings.TrimSpace(strings.Split(xff, ",")[0])
			if net.ParseIP(first) != nil {
				return first
			}
		}
	}
	if ip, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return ip
	}
	return "unknown"
}

func isDirectLoopback(r *http.Request) bool {
	if r.Header.Get("CF-Connecting-IP") != "" || r.Header.Get("X-Forwarded-For") != "" {
		return false
	}
	ip, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return false
	}
	parsed := net.ParseIP(ip)
	return parsed != nil && parsed.IsLoopback()
}

// --- responses --------------------------------------------------------------

var limitMessages = map[string]string{
	"blocked":           "Akses ke layanan Kryzen Team Free dibatasi untuk alamat IP ini.",
	"rate":              "Terlalu banyak permintaan. Mohon tunggu sebentar, lalu coba lagi.",
	"ip-day-req":        "Batas permintaan harian untuk alamat IP ini telah tercapai. Mohon coba lagi besok.",
	"ip-day-tokens":     "Batas token harian untuk alamat IP ini telah tercapai. Mohon coba lagi besok.",
	"global-day-tokens": "Supply komunitas Kryzen Team Free hari ini telah habis. Mohon tunggu hingga bantuan supply berikutnya tersedia, lalu coba lagi. Silakan hubungi Nasir di 0823-5303-5070 selaku supplier key yang menangani provider Kryzen. Terima kasih atas pengertian Anda.",
	"concurrency":       "Terlalu banyak permintaan bersamaan. Mohon tunggu sebentar, lalu coba lagi.",
}

func sendJSON(w http.ResponseWriter, status int, obj any) {
	body, _ := json.Marshal(obj)
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func sendError(w http.ResponseWriter, status int, message, code string) {
	if status == http.StatusTooManyRequests {
		w.Header().Set("Retry-After", "60")
	}
	sendJSON(w, status, map[string]any{
		"error": map[string]any{"message": message, "type": "kryzen_proxy_error", "code": code},
	})
}

// --- secret scrubbing -------------------------------------------------------

// encodeURIComponent matches the JS variant server.mjs scrubbed for.
func encodeURIComponent(s string) string {
	var b strings.Builder
	for _, c := range []byte(s) {
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
			strings.ContainsRune("-_.!~*'()", rune(c)) {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func (s *server) secretVariants() [][]byte {
	seen := map[string]bool{}
	var out [][]byte
	for _, v := range []string{s.cfg.upstreamKey, encodeURIComponent(s.cfg.upstreamKey)} {
		if v != "" && !seen[v] {
			seen[v] = true
			out = append(out, []byte(v))
		}
	}
	return out
}

const redactedMarker = "[redacted]"

func (s *server) redactSecrets(text string) string {
	out := text
	for _, v := range s.secretVariants() {
		out = strings.ReplaceAll(out, string(v), redactedMarker)
	}
	return out
}

var secretFieldRe = regexp.MustCompile(`(?i)^(key|api_?key|token|secret|authorization)$`)

func (s *server) stripSecrets(value any) any {
	switch v := value.(type) {
	case string:
		return s.redactSecrets(v)
	case []any:
		for i := range v {
			v[i] = s.stripSecrets(v[i])
		}
		return v
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, val := range v {
			if secretFieldRe.MatchString(k) {
				continue
			}
			out[s.redactSecrets(k)] = s.stripSecrets(val)
		}
		return out
	default:
		return value
	}
}

// streamRedactor replaces the key in a byte stream even when split
// across chunk boundaries, holding back only the longest suffix that
// is a proper prefix of the key (usually zero bytes).
type streamRedactor struct {
	variants [][]byte
	pending  []byte
}

func (r *streamRedactor) scrub(buf []byte) []byte {
	out := buf
	for _, variant := range r.variants {
		out = bytes.ReplaceAll(out, variant, []byte(redactedMarker))
	}
	return out
}

func (r *streamRedactor) push(chunk []byte) []byte {
	buf := r.scrub(append(r.pending, chunk...))
	hold := 0
	for _, variant := range r.variants {
		max := len(variant) - 1
		if max > len(buf) {
			max = len(buf)
		}
		for k := max; k > hold; k-- {
			if bytes.Equal(buf[len(buf)-k:], variant[:k]) {
				hold = k
				break
			}
		}
	}
	r.pending = append([]byte(nil), buf[len(buf)-hold:]...)
	return buf[:len(buf)-hold]
}

func (r *streamRedactor) flush() []byte {
	out := r.scrub(r.pending)
	r.pending = nil
	return out
}

// --- upstream ----------------------------------------------------------------

func (s *server) upstreamHeaders(req *http.Request) http.Header {
	h := http.Header{}
	h.Set("Authorization", "Bearer "+s.cfg.upstreamKey)
	ct := req.Header.Get("Content-Type")
	if ct == "" {
		ct = "application/json"
	}
	h.Set("Content-Type", ct)
	accept := req.Header.Get("Accept")
	if accept == "" {
		accept = "application/json"
	}
	h.Set("Accept", accept)
	h.Set("User-Agent", "9router-pro-kryzen-proxy")
	return h
}

func (s *server) cachedGet(w http.ResponseWriter, r *http.Request, upstreamPath, ip string) {
	s.cacheMu.Lock()
	hit := s.cache[upstreamPath]
	s.cacheMu.Unlock()
	if hit != nil && time.Since(hit.at) < time.Minute {
		w.Header().Set("Content-Type", hit.contentType)
		w.Header().Set("Content-Length", strconv.Itoa(len(hit.body)))
		w.WriteHeader(hit.status)
		_, _ = w.Write(hit.body)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.cfg.upstream+upstreamPath, nil)
	if err != nil {
		sendError(w, http.StatusBadGateway, limitMessages["global-day-tokens"], "supply_unavailable")
		return
	}
	req.Header = s.upstreamHeaders(r)
	resp, err := s.client.Do(req)
	if err != nil {
		sendError(w, http.StatusBadGateway, limitMessages["global-day-tokens"], "supply_unavailable")
		return
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
	if err != nil {
		sendError(w, http.StatusBadGateway, limitMessages["global-day-tokens"], "supply_unavailable")
		return
	}
	contentType := resp.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/json"
	}
	var body []byte
	var parsed any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if dec.Decode(&parsed) == nil {
		stripped := s.stripSecrets(parsed)
		if strings.HasPrefix(upstreamPath, "/usage") {
			if obj, ok := stripped.(map[string]any); ok {
				if totals, ok := obj["totals"]; ok {
					stripped = map[string]any{"totals": totals}
				}
			}
		}
		body, _ = json.Marshal(stripped)
	} else {
		body = []byte(s.redactSecrets(string(raw)))
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		s.cacheMu.Lock()
		s.cache[upstreamPath] = &cachedResponse{at: time.Now(), status: resp.StatusCode, body: body, contentType: contentType}
		s.cacheMu.Unlock()
	}
	log.Printf("kryzen-proxy GET %s ip=%s status=%d", upstreamPath, ip, resp.StatusCode)
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(body)
}

var totalTokensRe = regexp.MustCompile(`"total_tokens"\s*:\s*(\d+)`)

func (s *server) chatCompletions(w http.ResponseWriter, r *http.Request, ip string) {
	admission, errKind := s.acquireLimits(ip, isDirectLoopback(r), estimateReserve(r.ContentLength))
	if errKind != "" {
		log.Printf("kryzen-proxy limited ip=%s reason=%s", ip, errKind)
		sendError(w, http.StatusTooManyRequests, limitMessages[errKind], errKind)
		return
	}
	started := time.Now()
	var settledTokens int64
	defer func() { admission.release(settledTokens) }()

	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBodyBytes+1))
	if err != nil {
		return // client went away; never spend supply on nobody
	}
	if len(raw) > maxBodyBytes {
		sendError(w, http.StatusRequestEntityTooLarge, "Request body too large", "body_too_large")
		return
	}
	// Ask upstream for usage on streams so caps count real usage.
	body := raw
	var payload map[string]any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if dec.Decode(&payload) == nil && payload["stream"] == true {
		if _, has := payload["stream_options"]; !has {
			payload["stream_options"] = map[string]any{"include_usage": true}
			if encoded, err := json.Marshal(payload); err == nil {
				body = encoded
			}
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), upstreamTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.cfg.upstream+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		sendError(w, http.StatusBadGateway, limitMessages["global-day-tokens"], "supply_unavailable")
		return
	}
	req.Header = s.upstreamHeaders(r)
	resp, err := s.client.Do(req)
	if err != nil {
		log.Printf("kryzen-proxy POST /chat/completions ip=%s upstream-error=%T", ip, err)
		sendError(w, http.StatusBadGateway, limitMessages["global-day-tokens"], "supply_unavailable")
		return
	}
	defer resp.Body.Close()

	contentType := resp.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/json"
	}
	isSSE := strings.Contains(contentType, "text/event-stream")
	bufferError := (resp.StatusCode < 200 || resp.StatusCode >= 300) && !isSSE
	redactor := &streamRedactor{variants: s.secretVariants()}
	flusher, _ := w.(http.Flusher)
	headWritten := false
	writeHead := func() {
		if headWritten {
			return
		}
		headWritten = true
		h := w.Header()
		h.Set("Content-Type", contentType)
		h.Set("Cache-Control", "no-store")
		w.WriteHeader(resp.StatusCode)
	}
	writeChunk := func(chunk []byte) {
		if len(chunk) == 0 {
			return
		}
		writeHead()
		_, _ = w.Write(chunk)
		if flusher != nil {
			flusher.Flush() // SSE tokens leave immediately
		}
	}
	if !bufferError {
		writeHead()
		if flusher != nil {
			flusher.Flush()
		}
	}

	var responseBytes int64
	var usageTokens int64 = -1
	tail := ""
	var errorChunks [][]byte
	var errorBytes int
	errorOverflow := false
	buf := make([]byte, 32*1024)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			responseBytes += int64(n)
			tail += string(chunk)
			if len(tail) > 8192 {
				tail = tail[len(tail)-8192:]
			}
			if matches := totalTokensRe.FindAllStringSubmatch(tail, -1); len(matches) > 0 {
				if v, err := strconv.ParseInt(matches[len(matches)-1][1], 10, 64); err == nil {
					usageTokens = v
				}
			}
			if bufferError && !errorOverflow {
				errorChunks = append(errorChunks, append([]byte(nil), chunk...))
				errorBytes += n
				if errorBytes > errorBufferMax {
					errorOverflow = true
					writeChunk(redactor.push(bytes.Join(errorChunks, nil)))
					errorChunks = nil
				}
			} else {
				writeChunk(redactor.push(chunk))
			}
		}
		if readErr != nil {
			break
		}
	}

	if bufferError && !errorOverflow {
		text := string(bytes.Join(errorChunks, nil))
		var out []byte
		var parsed any
		dec := json.NewDecoder(strings.NewReader(text))
		dec.UseNumber()
		if dec.Decode(&parsed) == nil {
			out, _ = json.Marshal(s.stripSecrets(parsed))
		} else {
			out = []byte(s.redactSecrets(text))
		}
		writeHead()
		_, _ = w.Write(out)
	} else {
		writeChunk(redactor.flush())
		writeHead()
	}

	tokens := usageTokens
	if tokens < 0 {
		tokens = (int64(len(raw)) + responseBytes + 3) / 4
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		settledTokens = tokens
	}
	log.Printf("kryzen-proxy POST /chat/completions ip=%s status=%d tokens=%d ms=%d",
		ip, resp.StatusCode, tokens, time.Since(started).Milliseconds())
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ip := s.clientIP(r)
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/health":
		sendJSON(w, http.StatusOK, map[string]any{"ok": true, "service": "kryzen-proxy"})
	case r.Method == http.MethodGet && r.URL.Path == "/v1/models":
		s.cachedGet(w, r, "/models", ip)
	case r.Method == http.MethodGet && r.URL.Path == "/v1/usage":
		s.cachedGet(w, r, "/usage?limit=1", ip)
	case r.Method == http.MethodPost && r.URL.Path == "/v1/chat/completions":
		s.chatCompletions(w, r, ip)
	default:
		sendError(w, http.StatusNotFound, "Not found", "not_found")
	}
}

func main() {
	cfg, err := loadConfig()
	if err != nil {
		log.Fatalf("kryzen-proxy: %v", err)
	}
	if cfg.memLimitMB > 0 {
		debug.SetMemoryLimit(int64(cfg.memLimitMB) << 20)
	}
	s := newServer(cfg)
	srv := &http.Server{
		Addr:              fmt.Sprintf("127.0.0.1:%d", cfg.port),
		Handler:           s,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		// No WriteTimeout: long streams are the whole point; the
		// per-request context bounds upstream work at 180s.
	}
	go func() {
		sig := make(chan os.Signal, 1)
		notifySignals(sig)
		<-sig
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
		s.flushState()
	}()
	log.Printf("kryzen-proxy listening on 127.0.0.1:%d rpm=%d ipDayReq=%d ipDayTokens=%d dayTokens=%d",
		cfg.port, cfg.rpm, cfg.ipDayReq, cfg.ipDayTokens, cfg.dayTokens)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
