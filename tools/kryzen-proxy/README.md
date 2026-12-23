# Kryzen Team Free supply proxy

Server-side proxy for the Kryzen Team Free community lane. The donated
upstream base URL + API key live only in this server's `.env`
(mode 600, never committed); shipped 9Router Pro code contains no
supply credential, only this proxy's public address.

## Run

```sh
cp .env.example .env   # fill upstream base + key, chmod 600 .env
# Heap-capped: uncapped V8 retains peak RSS (~96MB aged); capped it
# settles ~64MB and cannot regrow to peak. PM2: put the same values in
# the app env (NODE_OPTIONS / MALLOC_*) and `pm2 save`.
NODE_OPTIONS="--max-old-space-size=96 --max-semi-space-size=1" \
MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072 \
node server.mjs        # binds 127.0.0.1:20129
```

Front it with a tunnel / reverse proxy (production:
`kryzen.exsala.de` via Cloudflare Tunnel to `127.0.0.1:20129`).
The router's community provider defaults to
`https://kryzen.exsala.de/v1`; `KRYZEN_TEAM_BASE_URL` /
`KRYZEN_TEAM_API_KEY` env on a router overrides it (self-hosted
supply or a direct upstream key).

## Limits (env-tunable)

Per-IP requests/minute, per-IP daily requests + tokens, and a global
daily token cap protect the donated supply. Admission reserves an
estimated token amount against the caps and bounds concurrent chats
(per-IP + global), so a burst cannot overshoot the daily caps before
usage settles. Invalid numeric env values fall back to the defaults
instead of disabling a cap. Direct loopback callers (the same-box
router, no proxy headers) skip the per-IP caps since they aggregate
all local users behind one address, but still count toward the
global caps. Client IP comes from `CF-Connecting-IP` only;
`X-Forwarded-For` is honored solely with `KRYZEN_PROXY_TRUST_XFF=1`
behind a trusted reverse proxy that overwrites it. The supply key is
scrubbed from every relayed upstream body, including error pages and
streamed replies. Counters persist in `state.json`. Rotating the
supply key = edit `.env`, restart.
