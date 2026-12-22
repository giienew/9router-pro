# Kryzen Team Free supply proxy

Server-side proxy for the Kryzen Team Free community lane. The donated
upstream base URL + API key live only in this server's `.env`
(mode 600, never committed); shipped 9Router Pro code contains no
supply credential, only this proxy's public address.

## Run

```sh
cp .env.example .env   # fill upstream base + key, chmod 600 .env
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
daily token cap protect the donated supply. Direct loopback callers
(the same-box router, no proxy headers) skip the per-IP caps since
they aggregate all local users behind one address, but still count
toward the global cap. Counters persist in `state.json`. Rotating
the supply key = edit `.env`, restart.
