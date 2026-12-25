# syntax=docker/dockerfile:1.7
# glibc (slim), NOT alpine/musl: package-lock.json is generated on glibc and
# pins only *-linux-x64-gnu native bindings (lightningcss, @tailwindcss/oxide,
# @next/swc, @wreq-js/binding). `npm ci` on musl therefore never installs the
# musl variants and `next build` dies with
# "Cannot find module '../lightningcss.linux-x64-musl.node'" (Easypanel pro.40).
ARG NODE_IMAGE=node:22.23.4-slim
ARG NPM_REGISTRY=https://registry.npmjs.org/
ARG APP_VERSION=unknown

FROM ${NODE_IMAGE} AS base
WORKDIR /app

FROM base AS builder
ARG NPM_REGISTRY

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN --mount=type=cache,target=/root/.npm \
    if [ -f package-lock.json ]; then npm ci \
      --registry="${NPM_REGISTRY}" \
      --fetch-retries=5 \
      --fetch-retry-factor=2 \
      --fetch-retry-mintimeout=10000 \
      --fetch-retry-maxtimeout=120000 \
      --fetch-timeout=300000; \
    else npm install \
      --registry="${NPM_REGISTRY}" \
      --fetch-retries=5 \
      --fetch-retry-factor=2 \
      --fetch-retry-mintimeout=10000 \
      --fetch-retry-maxtimeout=120000 \
      --fetch-timeout=300000; fi

COPY . ./
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# Go sidecar binary (optional hot path: static assets, /v1/models
# cache, chat guard). Shipped in the image so Docker/Easypanel users
# can front Node with it; not auto-started — Node stays the default
# entrypoint exactly as before.
FROM golang:1.23-bookworm AS sidecar-builder
WORKDIR /src
COPY tools/go-sidecar/ ./
RUN CGO_ENABLED=0 go build -ldflags="-s -w" -o /9router-sidecar .

FROM ${NODE_IMAGE} AS runner
ARG APP_VERSION
WORKDIR /app

LABEL org.opencontainers.image.title="9router-pro" \
      org.opencontainers.image.version="${APP_VERSION}"

ENV NODE_ENV=production
ENV PORT=20127
ENV HOSTNAME=0.0.0.0
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATA_DIR=/app/data
ENV SIDECAR_STATIC_DIR=/app

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/custom-server.js ./custom-server.js
COPY --from=builder /app/open-sse ./open-sse
# Next file tracing can omit sibling files; MITM runs server.js as a separate process.
COPY --from=builder /app/src/mitm ./src/mitm
# Standalone node_modules may omit deps only required by the MITM child process.
COPY --from=builder /app/node_modules/node-forge ./node_modules/node-forge
# Ensure `next` is available at runtime in case tracing did not include it.
COPY --from=builder /app/node_modules/next ./node_modules/next
# sql.js loads dist/sql-wasm.wasm by path at runtime; tracing only follows JS imports,
# so the last-resort DB driver would abort with ENOENT on the missing binary.
COPY --from=builder /app/node_modules/sql.js ./node_modules/sql.js
# node-machine-id is createRequire-loaded at runtime; tracing omits it.
COPY --from=builder /app/node_modules/node-machine-id ./node_modules/node-machine-id

RUN mkdir -p /app/data && chown -R node:node /app && \
  mkdir -p /app/data-home && chown node:node /app/data-home && \
  ln -sf /app/data-home /root/.9router 2>/dev/null || true

# gosu = su-exec equivalent for the entrypoint privilege drop; wget for the
# healthcheck (slim ships neither).
RUN apt-get update && apt-get install -y --no-install-recommends \
      gosu ffmpeg wget ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=sidecar-builder /9router-sidecar /usr/local/bin/9router-sidecar
COPY docker-entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 20127

# Shell form so ${PORT} expands: Easypanel overrides PORT=80, a hardcoded
# 20127 healthcheck then always fails and Swarm restart-loops the service
# ("Service is not reachable", pro.40 Easypanel report).
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-20127}/api/health" || exit 1

ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "custom-server.js"]
