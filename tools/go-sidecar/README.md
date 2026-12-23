# Go sidecar (optional hot path)

Node stays the brain — auth, quota, combos, prompt injection, provider
selection and every Pro feature are unchanged. This sidecar only owns the
socket work for chat traffic: pooled connections to Node, immediate SSE
flushing, slow-client backpressure isolation, and a concurrency guard
that answers `503 + Retry-After` instead of piling a burst onto the Node
event loop.

It does **not** replace the router and it does not make the dashboard
lighter; total RAM grows by the sidecar's own footprint (~10 MB). What it
buys is steadier chat streaming under many concurrent / slow clients.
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

| Env | Default | Meaning |
| --- | --- | --- |
| `SIDECAR_LISTEN` | `127.0.0.1:20130` | listen address |
| `SIDECAR_UPSTREAM` | `http://127.0.0.1:20127` | Node router |
| `SIDECAR_MAX_INFLIGHT` | `256` | concurrent chat requests |
| `SIDECAR_QUEUE_WAIT` | `5s` | wait for a slot before 503 |

`GET /healthz` reports sidecar + upstream health, `GET /metrics`
reports inflight/total/shed/error counters.
