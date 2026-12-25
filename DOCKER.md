# Docker — 9Router Pro

There is **no Pro image on Docker Hub**. `decolua/9router` is the upstream
original and does **not** contain Pro features (Prompt Injection, per-key
quotas/limits, Admin, spam ranking) — deploying it silently downgrades you.
Build the image from this repo instead; it takes one command.

## Quick start (compose, recommended)

```bash
git clone https://github.com/giienew/9router-pro.git
cd 9router-pro
cp .env.example .env   # set INITIAL_PASSWORD for the first login
docker compose up -d --build
```

App listens on port `20127`. Open: http://localhost:20127

The compose file builds locally (`9router-pro:local`), health-checks
`/api/health`, caps log rotation (10 MB × 3), and stores data in the
`9router-data` volume (`DATA_DIR=/app/data`).

## Quick start (plain docker)

```bash
docker build -t 9router-pro .
docker run -d \
  -p 20127:20127 \
  -v 9router-data:/app/data \
  -e DATA_DIR=/app/data \
  -e INITIAL_PASSWORD=change-me \
  --name 9router-pro \
  9router-pro
```

## Manage container

```bash
docker logs -f 9router-pro    # view logs
docker stop 9router-pro       # stop
docker start 9router-pro      # start again
docker rm -f 9router-pro      # remove (data volume survives)
```

## Data persistence

Data lives under `$DATA_DIR/` (`/app/data` in the container):

```text
$DATA_DIR/
├── db/data.sqlite   # main SQLite database
└── ...              # generated secret files (0600), certs, logs
```

Back up the volume (or use the dashboard backup) before upgrading. The
generated secret files in the data dir (`credential-key`, `jwt-secret`,
`api-key-secret`, `machine-id-salt`) are part of your install — losing them
means encrypted credentials and existing API keys stop validating.

## Optional env vars

- `INITIAL_PASSWORD` — first-login password on a fresh install (change it
  in the dashboard after logging in). Also a recovery path for a pending
  reset-default password.
- `PRO_CREDENTIAL_KEY` — 32-byte hex/base64 key for at-rest credential
  encryption. If unset, one is auto-generated into `$DATA_DIR/credential-key`
  (mode 0600). Setting it explicitly is recommended if you move data dirs.
- `PORT`, `HOSTNAME`, `DATA_DIR` — as usual.
- `HEADROOM_URL` — only if you run the optional Headroom sidecar below.

## Optional Headroom sidecar

Headroom is a third-party token-saver proxy; it is not required for
routing and is **not** in the default compose stack. To use it, uncomment
the `headroom` service and the `HEADROOM_URL` line in `docker-compose.yml`,
then enable it in the dashboard (`Endpoint` → `Token Saver` → `Headroom`).

## Update

```bash
git pull
docker compose up -d --build
```

Your data volume is untouched. Check the dashboard update banner / GitHub
releases for the latest `v0.5.109-pro.N` version.

## Build notes

- Node `>=22.23.4` (`.nvmrc`, Dockerfile base `node:22.23.4-slim`,
  `engines` in both package.json files — `node:sqlite` needs ≥22.6).
  glibc/slim, not Alpine: the lockfile pins only `*-linux-x64-gnu` native
  bindings, so a musl build fails in `next build` (lightningcss).
- Dependencies install with `npm ci` from the committed `package-lock.json`
  (falls back to `npm install` if the lockfile is absent).
- `APP_VERSION` build arg stamps the image label:
  `docker build --build-arg APP_VERSION=0.5.109-pro.42 -t 9router-pro .`
- Regional mirror: `--build-arg NPM_REGISTRY=...`
- The image carries a `HEALTHCHECK` against `/api/health` (503 when the DB
  is down or a provider breaker is open).
