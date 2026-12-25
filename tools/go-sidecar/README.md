# Go sidecar (optional hot path)

Node stays the brain — auth, quota, combos, prompt injection, provider
selection and every Pro feature are unchanged. This sidecar only owns the
socket work for chat traffic: pooled connections to Node, immediate SSE
flushing, slow-client backpressure isolation, and a concurrency guard
that answers `503 + Retry-After` instead of piling a burst onto the Node
event loop.

Fase A: it also serves dashboard static assets (`/_next/static/*`
immutable + gzip, `public/` icons/logos) straight from the standalone
build on disk and caches `GET /v1/models` per caller (cache key is a
hash of the API key + client IP, so restricted keys never see each
other's catalog; 30s TTL, only 200s cached, stale-if-error up to 5m).
Static and cache hits never touch Node — including not waking a
sleeping one. It does **not** replace the router; total RAM grows by
the sidecar's own footprint (~10 MB). What it buys is steadier chat
streaming under many concurrent / slow clients and asset/models
traffic off the Node event loop.
If it is not running, clients use the Node port directly — that is the
fallback, and nothing else changes.

## Run

```sh
cd tools/go-sidecar
go build -o 9router-sidecar .
SIDECAR_LISTEN=127.0.0.1:20130 SIDECAR_UPSTREAM=http://127.0.0.1:20127 ./9router-sidecar
```

Point chat clients at `http://127.0.0.1:20130/v1` instead of `:20127/v1`.
Keep it on loopback (or behind your existing reverse proxy / tunnel):
it forwards the real client IP via `X-Forwarded-For`, which
`custom-server.js` only trusts from a loopback peer.

It can also front the whole router as the main public path: point your
tunnel/reverse-proxy ingress for the router hostname at
`127.0.0.1:20130` instead of `:20127`. Dashboard, API and chat all
proxy through (only chat POSTs hit the concurrency guard), the real
client IP survives (first `X-Forwarded-For` entry + `CF-Connecting-IP`
pass through untouched), and rollback is pointing the ingress back at
`:20127`. `/healthz` and `/metrics` answer only direct loopback
requests — through the tunnel they fall through to Node, so counters
never leak publicly.

| Env | Default | Meaning |
| --- | --- | --- |
| `SIDECAR_LISTEN` | `127.0.0.1:20130` | listen address |
| `SIDECAR_UPSTREAM` | `http://127.0.0.1:20127` | Node router |
| `SIDECAR_MAX_INFLIGHT` | `256` | concurrent chat requests |
| `SIDECAR_QUEUE_WAIT` | `5s` | wait for a slot before 503 |
| `SIDECAR_STATIC_DIR` | auto-detect | standalone root holding `.next/static` + `public` (cwd, exe dir, `.next/standalone`, `/app`); unset/invalid = static off, proxy fallback |
| `SIDECAR_MODELS_CACHE_TTL` | `30s` | per-key `/v1/models` cache TTL (`0` disables) |
| `SIDECAR_MEM_LIMIT_MB` | `64` | soft Go heap cap (`0` = Go default) |
| `SIDECAR_GOGC` | Go default | optional GC percent (e.g. `50`) |

`GET /healthz` reports sidecar + upstream health. `GET /metrics`
(local-only) serves Prometheus text: request counters by route group
and status class, shed/upstream-error counters, inflight gauge and a
request-duration histogram. `GET /metrics?format=json` keeps the small
JSON shape. Node itself exposes `GET /api/metrics` for fleet, usage,
breaker, cache and process gauges.

## Idle-sleep supervisor (opt-in, lightest idle)

Set `SIDECAR_NODE_CMD` and the sidecar owns Node's lifecycle: it spawns
Node on the first request and stops it after `SIDECAR_IDLE_TIMEOUT`
with zero requests in flight. Idle RAM is then the sidecar alone
(~10MB, soft-capped by `SIDECAR_MEM_LIMIT_MB`, default 64) instead of
Node+sidecar (~160-205MB). The waking request pays one Node cold start
(~1-2s). `/healthz` reports `"node":"asleep"` without waking it, so
container healthchecks do not restart-loop or keep Node awake.

```sh
SIDECAR_LISTEN=0.0.0.0:20127 \
SIDECAR_UPSTREAM=http://127.0.0.1:20128 \
SIDECAR_NODE_CMD="node custom-server.js" \
SIDECAR_NODE_DIR=/app \
SIDECAR_IDLE_TIMEOUT=10m \
PORT=20128 HOSTNAME=127.0.0.1 ./9router-sidecar
```

Trade-offs, honestly: background token refresh pauses while asleep
(resumes on wake — a token may need its first refresh on the waking
request), in-memory sticky routing resets, and busy API-selling
instances rarely idle long enough to sleep. Best for personal /
small-VPS installs. Leave unset when PM2/systemd already manages Node.

Build small: `go build -ldflags="-s -w" -o 9router-sidecar .` (~6MB).
The Docker image ships the binary at `/usr/local/bin/9router-sidecar`
with `SIDECAR_STATIC_DIR=/app` preset; it is not auto-started — front
Node with it explicitly (listen on the public port, upstream Node on
an internal port) or keep the default Node entrypoint.

**Sleep-mode caveats (read before enabling):** PM2/systemd must manage
the Go binary only — if it also manages Node it will resurrect it and
fight the supervisor. If Node owns your Cloudflare tunnel/MITM, sleeping
kills the tunnel (quick-tunnel URLs rotate on wake): point the tunnel at
the sidecar port and run cloudflared separately, or keep sleep off.
Per-key rate-limit windows and login lockouts are in-memory and reset
on sleep (DB token quota still holds) — key sellers should keep sleep
off or use a long idle timeout. An open dashboard tab holds an SSE
stream and correctly prevents sleep; external monitors must poll
`/healthz`, never `/api/health` (that wakes Node). Docker healthchecks
must target the sidecar `/healthz` in sleep mode.
