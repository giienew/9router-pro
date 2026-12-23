<div align="center">
  <img src="./public/banner-about-v1.webp" alt="9Router Pro by Gienetic × Kryzen Team" width="880"/>

<p align="center"><img src="public/logo-pro-v4.png" alt="9Router Pro" width="72" height="72" /> &nbsp;&times;&nbsp; <img src="public/kryzen-team-logo.webp" alt="Kryzen Team" width="72" height="72" /></p>
<p align="center"><strong>9Router Pro</strong> by Gienetic &times; Kryzen Team</p>

  # 9Router Pro

  **One endpoint for every AI provider, model, and API key you own — with Prompt Injection, per-key quotas and limits, fleet-grade fallback, and a dashboard made to be shown off.**

  By **Gienetic × Kryzen Team** · [Telegram](https://t.me/Gieneticc) · [WhatsApp](https://wa.me/6289505472234) · [Instagram](https://instagram.com/ayogiakbar) · [Kryzen Team Channel](https://whatsapp.com/channel/0029VbCtoYV8vd1MdaSmUg2l) · [ayogiakbar.cv](https://ayogiakbar.cv)

  [![GitHub stars](https://img.shields.io/github/stars/giienew/9router-pro?style=flat-square&logo=github)](https://github.com/giienew/9router-pro/stargazers)
  [![GitHub forks](https://img.shields.io/github/forks/giienew/9router-pro?style=flat-square&logo=github)](https://github.com/giienew/9router-pro/network/members)
  [![Latest release](https://img.shields.io/github/v/release/giienew/9router-pro?style=flat-square&label=release&logo=github)](https://github.com/giienew/9router-pro/releases)
  [![npm version](https://img.shields.io/npm/v/9router-pro?style=flat-square&logo=npm)](https://www.npmjs.com/package/9router-pro)
  [![npm downloads](https://img.shields.io/npm/dm/9router-pro?style=flat-square&logo=npm)](https://www.npmjs.com/package/9router-pro)
  [![License: MIT](https://img.shields.io/github/license/giienew/9router-pro?style=flat-square)](./LICENSE)
  [![Open issues](https://img.shields.io/github/issues/giienew/9router-pro?style=flat-square&logo=github)](https://github.com/giienew/9router-pro/issues)
  [![Last commit](https://img.shields.io/github/last-commit/giienew/9router-pro?style=flat-square&logo=github)](https://github.com/giienew/9router-pro/commits)
  [![Node.js](https://img.shields.io/badge/node-%3E%3D22.23.4-brightgreen?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
  [![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square)](https://github.com/giienew/9router-pro/pulls)

  Based on [9Router](https://github.com/decolua/9router) by decolua (MIT) — rebuilt as a Pro edition for selling API access, serving AI agents, and managing large key fleets.

  <img src="./images/pro-dashboard.png" alt="9Router Pro — Monitoring Dashboard" width="800"/>

</div>

## 🆕 What's new in pro.41

- **Kryzen Team Free** — a community provider (Supply by NasirXML) that is ready with zero setup: no key or base URL to enter, models auto-detected, total usage on the Quota page. Supply is served through a community proxy with per-IP limits; if supply runs out you get a clear message instead of a raw upstream error.
- **JS + Go** — Pro now ships an optional Go sidecar (`tools/go-sidecar/`): Node stays the brain (auth, quotas, combos, Prompt Injection), Go guards the hot chat path with connection pooling, instant SSE flushing, slow-client isolation and a concurrency guard. Optional idle-sleep supervision drops idle memory to a few MB. Measured on our live box: health/chat rejection throughput roughly doubled through the sidecar (285–307 req/s vs 135–139 direct).
- **Lighter everywhere** — Docker heap is capped from the cgroup limit (no more 2–3 GB containers), `/api/health` no longer decrypts every connection, lazy-loaded charts, and a slimmer standalone build.
- **9Router Pro strategy** — *Sticky Last Active Instant Failover*: whichever provider/key last returned 200 keeps serving; on error it fails over instantly until something returns 200 again. Available at combo, connection and global level, always last in the dropdown.
- **15 new built-in providers with icons** (Freepi, Malibu, Maikaverse, Bansos Gratis, Ascnd, QzRouter, 100M Seek, 60db, CanTrustAI, Easy GonkaAI, OneOver, Oxion, Poenix, Regolo, SmartsProxy), auto-detected models, and per-key quota on the Quota page wherever the upstream exposes a quota API — honest "no quota API" where it doesn't. Adding a base URL that already exists attaches to the existing provider instead of creating a double card.
- **Endpoint & Admin** — per-key limits can be shared (Semua) or per-IP; Admin gains per-key IP allow/block lists; minimalist key cards with a usage line that follows each key's own setting; search by name or key; full sideways key reveal.
- **Auth & profile** — default password `9routerpro` works from domain or localhost with a forced change on first login; avatar + nickname in the navbar with a profile popup; CLI Change/Reset Password.
- **CLI hardened** — update check fixed for `pro.N` versions, unknown arguments no longer start (and kill) a server, `--help` no longer installs anything, doctor/setup use the real port, passwords/keys are masked while typing.
- **Prompt Injection page** — consistent uppercase section titles, Export/Import on the Templates row, scrollable injections list, cleaner template cards.

## ⚖️ Pro vs the Go port (9router-go) — measured, honestly

People ask if the Go rewrite ([9router-go](https://github.com/luqman-v1/9router-go) by luqman-v1) is simply "better". We benchmarked Pro (pro.33) against 9router-go v1.9.18 on the same box, against a copy of the same live database, in December 2026. Neither wins everything:

| What was measured | 9router-go | 9Router Pro | Winner |
|---|---|---|---|
| Cold startup to healthy | ~104 ms | ~1,300 ms | **Go, ~12x** |
| Idle memory | ~115 MB | ~147 MB bench / ~290 MB live with traffic | **Go** |
| Real chat p50 (same upstream model) | 233–244 ms | 289–396 ms | **Go, ~20–40%** — but most of that time is the upstream provider, not the router |
| `GET /v1/models` | 5.2 req/s, p50 876 ms | 129 req/s, p50 29 ms | **Pro, ~25x** (60 s model-list cache; Go refetches catalogs per request) |
| Best trivial-endpoint throughput | ~2,450 req/s, RSS grew to ~357 MB after load | — | The "32K RPS / 42 MB" Go claim did **not** reproduce on our box |
| Prompt Injection, per-key quotas/limits, Admin/spam ranking, encrypted-at-rest credentials | ❌ | ✅ | **Pro** (feature set, not speed) |
| Single static binary, no Node runtime | ✅ | ❌ needs Node ≥22.23.4 | **Go** |

**So which should you pick?** Pick **Go** if you want the smallest footprint, instant startup, and a single binary, and you don't need Pro's selling/agent features. Pick **Pro** if you sell API access or run agents: Prompt Injection, per-key quotas and rate limits, fleet fallback, Admin monitoring, and a much faster `/v1/models` for clients that poll it. For actual AI answer speed, the upstream provider dominates — the router language is a small part of the total either way.

One migration warning: Go cannot use a Pro database as-is (different API-key hash columns, different credential vault key), so switching is a migration, not a binary swap. Full notes further down: [Pro vs the Go port — what we measured](#pro-nodejs-vs-the-go-port--what-we-measured).

## ✨ What's Pro

- **Prompt Injection** (dashboard page) — one injection per target, zero learning curve:
  - **Global** — injected into every chat request
  - **Per user** — one per API key: a persona for whoever holds the key
  - **Per model** — one per model, matched by the name clients call (combo, alias, or `provider/model`)
  - **Per combo** — one prompt for a whole combo, shared by all its members with fallback and rotation; a variant can also be backed by a combo name
- **Two modes per injection** — a *single system prompt* (prepend or append), or a *chat script*: user/bot turns, as long as you like, inserted as a conversation that already happened. Fake history primes far harder than a system prompt alone.
- **Stacking** — a request receives at most three injections, ordered global → user → model. Injection happens after format translation through the router's own wire-aware injector (OpenAI, Claude, Gemini, Responses); idempotent on retries; fails open (a broken injection never breaks a chat).
- **Per-key token quotas** — a token budget per API key (24h / 7d / 30d, or **All time** with a Reset button) with live usage on the Endpoint page. (Upstream removed this feature; Pro brings it back.)
- **Key Limits for reselling** — per-API-key rate limits, all configurable per key on the Endpoint page: requests/minute, tokens/minute, requests/hour, requests/day and max concurrent requests, enforced with HTTP 429 + `Retry-After`. Shape every key to the plan you sold.
- **Custom Headers per provider** — every provider page has a Custom Headers card: set any header (e.g. a custom `User-Agent`) sent with every upstream call. Validated and stored per provider.
- **Combo context window** — each combo picks how its context window is sized: Min (smallest member, the default), Max (largest member), or a Custom value — set from the combo form.
- **Per-model editor** — every model can be edited from the dashboard: capabilities (9 toggles, on / off / inherit), a Context Window override, and a Max Output override. Custom models can be added the same way. Overrides are published through `/api/models` and `/v1/models`, so clients see them immediately.
- **Providers, organized** — custom (OpenAI/Anthropic-compatible) providers get their own **Provider Custom** section, an **All Connection Providers** shelf, and a **Test All** button in *every* section — custom providers included. Server-side search & pagination keeps tens of thousands of connections snappy, bulk add shows live progress, and each custom provider's icon is auto-detected from its endpoint's favicon.
- **Proxy Pools that maintain themselves** — a server-side **health check across every pool** with one-click cleanup of the dead ones. Per-provider proxy rotation (random / round-robin) can be pinned to a **hand-picked subset of pools**, chosen from a compact collapsible picker that folds away when you're done.
- **Balanced fallback** — health-tiered account selection (clean → suspect → cooldown, suspects heal after an hour) with least-recently-used spreading across the fleet, so a temporarily-limited key stops poisoning a whole combo.
- **Anti-Flaky Guard** — flaky upstream responses (empty bodies, truncated JSON, wrong content types) are detected and retried against the next account instead of failing your chat.
- **OpenCode Free, aligned** — the request wire format mirrors the official OpenCode CLI, plus in-place tool-call fingerprint normalization for clients whose tool schemas would otherwise be rejected.
- **Console Log in plain words** — a live request log that reads like sentences (MatLog-style rows), not stack traces.
- **Backup & restore** — full backups or selective per-section ones (providers, combos, keys, settings) straight from the dashboard.
- **Fully localized dashboard** — 34 languages, and the Indonesian translation is **100% complete** (1,827 strings — every label, description and help popover).
- **A dashboard made to be shown off** — neumorphism in **two modes, dark and light** (dark is the default): floating slabs, pill buttons and inputs, gradient toggles, hero-style numbers, spectrum charts, and Nunito throughout. One design language, done right on phone and laptop, toggled from the header menu and remembered across reloads.
- **Custom colours, dark to light** — pick any hue, then pick its shade: 6 dark-to-light dots per hue, with an exact-colour dot and hex readout. Your accent, your brightness, in both modes.
- **About page** — the project's front door inside the dashboard: banner, thank-you, issue-reporting paths (GitHub issue, owner Telegram, or send a fix `.md`), contact and community grid, donate, and star/fork — so users always know where to get help and who builds this.
- **Monitoring Dashboard** — a new first sidebar item: VPS specs, fastest and most-used providers, most-used API key, totals for providers, proxies, combos and keys, plus usage charts — all live, nothing fabricated.
- **Admin menu — the control room** — one place to run everything: a security center (encryption status, login lockouts, session revoke), the API key manager (masked keys, pause/resume, usage reset, regenerate), a spam/abuse ranking with IP blacklist, system status, and VPS maintenance (clear caches, restart, reset breakers, VACUUM, backup, disk cleanup). Minimalist by design: big numbers, short labels, and charts instead of walls of text.
- **Spam / Abuse ranking** — top callers ranked by request volume, errors and 429s, with the client IP, country flag and masked key per request. Block an IP in two taps and it gets a 403 on every public LLM endpoint before any provider call is made; the dashboard login is never blocked. VPN or proxied requests show as unknown.
- **Cloudflare Workers AI provider** — 53 models (chat, image, SystemOne) with live pricing, served through your own Cloudflare account.
- **Least-busy routing** — a selectable fallback strategy that routes to the provider with the fewest in-flight requests and recent errors, alongside the default Balanced strategy.
- **Live context windows** — `/v1/models` and combo seat limits publish real `context_length` and `max_completion_tokens` from compatible gateways' live model feeds, instead of static tables.
- **Per-model rate limiting** — a per-model request cap (default 120 req/60s per key, provider and model), enforced with HTTP 429 + `Retry-After`; combos fail over to the next member.
- **Encryption at rest** — provider credentials are encrypted in the database with AES-256-GCM (set `PRO_CREDENTIAL_KEY`); router keys are stored hashed and never returned whole except once at creation; sessions are revocable; logs are redacted so no credential ever lands in a log line.
- **Built-in prompt templates** — a library of ready templates, titled by model and marked **Bawaan** (built-in). Read-only: copy or apply one to your own target yourself. Nothing is auto-applied or bound to any model.
- **Template mini grid** — the template library is a compact grid (8 mini cards per screen, scrollable with scroll-snap), and the Templates header carries an icon-only reference button to an external prompt collection.
- **Lightweight by design** — no extra services, no database server: one Next.js app and a single SQLite file, the same footprint class as upstream.
- **Update notifications** that follow *this* repo's releases, and a **Donate** button wired to this project's own channels.

## 🔑 Key quotas & limits — how they work

On the **Endpoint** page, every API key has two independent controls. They solve different problems:

- **Token quota = how much in total** (a budget)
- **Key Limits = how fast** (a speed limit)

### Token quota — the budget

A quota like **100,000 tokens per 24 hours** means: the key may burn at most 100,000 tokens (input + output combined) inside the last 24 hours. It is checked before every request; a key at its limit gets **HTTP 429** until room frees up.

There is **no fixed reset hour** — no midnight reset, and no "24 hours from when you turned it on". Every token counts for exactly 24 hours after it was used, then drops off, one by one:

- Monday **10:00** — the key uses 100,000 tokens → quota full, key blocked
- Tuesday **10:00** — those tokens stop counting → the key can chat again

If usage is spread out, room comes back spread out too: usage from Monday 10:00 frees on Tuesday 10:00, usage from Monday 20:00 frees on Tuesday 20:00. If all usage happens in one burst, it behaves exactly like a daily reset — 24 hours after the burst.

Windows are **24 hours, 7 days or 30 days**, picked per key. Two things worth knowing: the check runs *before* a request, so one request can overshoot the limit (the *next* one gets blocked), and only tokens that upstream providers actually report are counted — pair the quota with Key Limits if you need a hard count of requests.

How much is 100,000 tokens? A normal chat exchange is ~500–2,000 tokens, but a single agent/coding request with a long context can burn 10,000–100,000+. A 100k/day quota suits light chat plans; agents need millions per day — or no quota, with Key Limits doing the guarding instead.

### Key Limits — the speed limit

Key Limits cap **how fast** a key may call, so one buyer cannot drain your pool or slow everyone else down — e.g. a buggy script looping 1,000 requests in a minute gets stopped at the key's cap while every other key is unaffected. All fields are per key and optional (**empty = unlimited**):

| Field | What it caps |
| --- | --- |
| Requests / min | Chat requests in the last minute |
| Tokens / min | Tokens burned in the last minute |
| Requests / hour | Chat requests in the last hour |
| Requests / day | Chat requests in the last 24 hours |
| Max concurrent | Requests running at the same time |

A key that crosses a limit gets **HTTP 429 with a `Retry-After` header** and a message naming the limit it hit — the request never reaches your upstreams. The Endpoint page shows each key's live usage (requests this minute, requests in flight). Request windows are tracked in memory, so they reset when Pro restarts; the token quota above is the durable budget.

**Typical seller setup:** give each plan its own key — e.g. a basic plan with 10 requests/min, 500 requests/day, max 2 concurrent, plus a token quota sized to the plan — and let buyers upgrade by editing numbers, not by reissuing keys.

## 📸 Screenshots

<p align="center">
  <img src="./images/pro-dashboard.png" alt="Monitoring Dashboard" width="800"/>
  <br/><em>Monitoring Dashboard — spectrum usage cards, VPS specs, fastest and most-used providers, most-used API key, and totals.</em>
</p>

<p align="center">
  <img src="./images/pro-endpoint.png" alt="Endpoint and API keys" width="800"/>
  <br/><em>Endpoint &amp; Key — local/tunnel/Tailscale endpoints, a copy-paste first request, and per-key quotas, limits, and live usage.</em>
</p>

<p align="center">
  <img src="./images/pro-usage.png" alt="Usage dashboard" width="800"/>
  <br/><em>Usage — request totals, latency, cached vs output tokens, and a live topology map of providers flowing through the router.</em>
</p>

<p align="center">
  <img src="./images/pro-providers.png" alt="Providers dashboard" width="800"/>
  <br/><em>Providers — custom providers, an all-connections shelf, and a Test All in every section.</em>
</p>

<p align="center">
  <img src="./images/pro-combos.png" alt="Model combos with fallback" width="800"/>
  <br/><em>Combos — group models under one name with a fallback strategy per combo, plus the Vision Adapter pool.</em>
</p>

<p align="center">
  <img src="./images/pro-prompt-injection.png" alt="Prompt Injection templates" width="800"/>
  <br/><em>Prompt Injection — built-in templates (Bawaan) as a compact mini grid; apply one to your own target yourself.</em>
</p>

<p align="center">
  <img src="./images/pro-chat-script.png" alt="Chat script injection editor" width="800"/>
  <br/><em>Chat script mode — scripted user/bot turns injected as a conversation that already happened.</em>
</p>

<p align="center">
  <img src="./images/pro-admin.png" alt="Admin overview" width="800"/>
  <br/><em>Admin — system status, request traffic, provider health, and per-key monitoring in one place.</em>
</p>

<p align="center">
  <img src="./images/pro-light.png" alt="9Router Pro light mode" width="800"/>
  <br/><em>Light mode — the same floating-slab language on a soft lavender-gray page. Dark stays the default.</em>
</p>

<p align="center">
  <img src="./images/pro-about.png" alt="9Router Pro About page" width="800"/>
  <br/><em>About — banner, issue paths, contacts, donate, and star/fork, inside the dashboard.</em>
</p>

## 💎 Why Pro?

The original 9Router is a great router — Pro is what it becomes when you actually run it as your daily gateway:

- **Prompt Injection** — the original has *no* custom system prompts at all. Pro gives every target one injection — **global**, **per API key**, and **per model** — each either a system prompt (prepend or append) or a scripted chat primed as fake history, injected wire-aware for OpenAI / Claude / Gemini / Responses bodies.
- **Per-key token quotas** — upstream *removed* this feature. Pro brings it back: a token budget per API key (24h / 7d / 30d, or All time with Reset) with live usage and 429 enforcement.
- **Per-model editor** — upstream shows models read-only. Pro lets you edit every model: capabilities, context window, max output — plus add custom models.
- **An identity** — a neumorphism dashboard in dark and light modes with floating slabs, pill everything, spectrum charts and a custom colour picker (any hue, dark to light), plus Pro branding throughout — including an About page that puts support and community one tap away.
- **Fleet care built in** — Balanced health-tiered fallback, the Anti-Flaky Guard, server-side proxy-pool health checks and per-provider rotation subsets keep a big key fleet healthy without babysitting.
- **An optimized hot path** — injection resolution is snapshot-cached and system prompts run as a single grouped pass per position: identical output, less work per request.
- **Updates that follow Pro** — release checks and the install command point at this repo's GitHub releases, not upstream's npm package.
- **Tested** — the Pro features ship with unit tests (5,198 passing in pro.34), and every release is deployed and checked live before it ships.
- **Made to be an agent's endpoint** — one base URL for Hermes-style setups, model switching by name, streaming + tool-call passthrough.

## 🤖 Built for agents — Hermes & friends

Pro is designed to sit in front of an AI agent (Hermes-style setups) as its single endpoint:

- **One base URL** — point the agent at `https://your-host/v1` with any client key; every combo and model is callable by name and listed in `/v1/models`, so model-switching menus just work.
- **Streaming + tool calls pass through** — verified end-to-end with agent-style requests.
- **The persona lives in the router, not the client** — injections are applied by Pro, so the agent keeps its behavior no matter which model answers. Switch models mid-flight; the injection follows.
- **Your own `*_un` lineup** — this is how the author's setup runs: six models, each with a permanent injection of its own (11K–102K characters), behind one endpoint. No client-side prompt juggling, no re-pasting per app.
- **Hand out keys safely** — per-key injections (a different persona per agent) plus per-key token quotas.

## ⚖️ Pro vs Original vs Other Forks

| | 9Router (original) | Typical forks | **9Router Pro** |
|---|---|---|---|
| Base stack | Next 16 / React 19 | often older (Next 14) | Next 16 / React 19 (upstream) |
| Custom system prompts | ❌ (fixed Caveman/Ponytail only) | per-model fields | ✅ Prompt Injection: global + per-user + per-model, prompt or chat script |
| Per-API-key system prompt | ❌ | ❌ | ✅ |
| Prepend/append control | ❌ | ❌ | ✅ |
| Dashboard accents | coral only | varies | ✅ custom colours (any hue, dark to light) |
| Dark + light modes | ✅ | varies | ✅ neumorphism in both, dark default |
| About / support page in dashboard | ❌ | ❌ | ✅ issue paths, contacts, donate, star/fork |
| Per-key token quotas | ❌ (removed upstream) | ❌ | ✅ 24h / 7d / 30d / All time budgets |
| Per-model editing (caps, context, max output) | ❌ | ❌ | ✅ edit + add custom models |
| Per-key rate limits (RPM/TPM/RPD/concurrency) | ❌ | ❌ | ✅ per key, 429 + Retry-After |
| Admin menu (security, keys, spam, maintenance) | ❌ | ❌ | ✅ the control room |
| Spam ranking + IP blacklist | ❌ | ❌ | ✅ ranked by volume/errors/429s |
| Credentials encrypted at rest | ❌ | ❌ | ✅ AES-256-GCM, keys hashed |
| Cloudflare Workers AI provider | ❌ | ❌ | ✅ 53 models, live pricing |
| Least-busy routing | ❌ | ❌ | ✅ selectable strategy |
| Test All per provider section (incl. custom) | ❌ | ❌ | ✅ |
| Proxy pool health check + dead-pool cleanup | ❌ | ❌ | ✅ server-side, all pools |
| Per-provider proxy rotation subsets | ❌ | ❌ | ✅ random / round-robin over picked pools |
| Health-tiered (Balanced) fallback | ❌ | ❌ | ✅ |
| Indonesian dashboard translation | ⚠️ has gaps | varies | ✅ 100% (1,827 strings) |
| `/v1/models` | ✅ healthy | ⚠️ had a 500 bug | ✅ healthy (upstream base) |
| Extra services (Prisma/Redis) | none | sometimes required | none |

### Pro (Node.js) vs the Go port — what we measured

People ask whether the Go rewrite of 9Router is faster. We benchmarked Pro (this repo, pro.33) against 9router-go v1.9.18 on the same box, against a copy of the same live database, in December 2026. Honest results — Go wins some, Pro wins others:

- **Startup and memory: Go wins.** Cold start to healthy: Go ~104 ms vs Pro ~1,300 ms. Idle memory: Go ~115 MB vs Pro ~147 MB (bench) / ~290 MB (live, with traffic).
- **Real chat: barely different.** Non-streaming chat through the same upstream model (dahl GLM): Go was ~20–40% faster at p50, but both were dominated by upstream time (~230 ms or more is the provider, not the router). For AI answer speed, the router language is a small part of the total.
- **`/v1/models`: Pro wins by ~25x.** Pro answered 129 req/s (p50 29 ms); Go answered 5.2 req/s (p50 876 ms). Pro caches the model list for 60 seconds; Go refetches provider catalogs on every request.
- **The "32K RPS / 42 MB" claims did not reproduce here.** Best Go throughput we measured was ~2,450 req/s on a trivial health endpoint, and Go's memory grew to ~357 MB after load (also 3–4x its idle). Treat vendor benchmarks as best-case numbers, including ours.
- **Migration gap: Go cannot use a Pro database as-is.** Pro stores API keys without `lookupHash`/`keyHash` (it verifies through a different hash column), and Pro encrypts provider credentials with `PRO_CREDENTIAL_KEY` while Go uses its own `ROUTER_MASTER_KEY` vault. Moving to Go with a Pro database needs a key/credential migration, not just a binary swap.

## 🚀 Quick Start (Pro)

```bash
npm install -g 9router-pro
9router-pro        # dashboard on http://localhost:20127
```

Then open the dashboard and log in. On a fresh install, set `INITIAL_PASSWORD` before first boot and sign in with it; there is no default password. Change it from the dashboard after your first login. Running in a container behind plain HTTP (Docker/Easypanel by IP:port)? Login works out of the box since pro.34 — the session cookie follows the transport. Locked out after a password reset? Set `INITIAL_PASSWORD` and restart; it replaces the pending reset default.

Then add a provider, and visit **Prompt Injection** to set up your injections.

### Other install methods

**From source:**

```bash
git clone https://github.com/giienew/9router-pro.git
cd 9router-pro
npm install
npm run build
npm run start        # dashboard on http://localhost:20127
```

**With Docker** (build the image from this repo — there is no Pro image on Docker Hub):

```bash
git clone https://github.com/giienew/9router-pro.git
cd 9router-pro
docker build -t 9router-pro .
docker run -d --name 9router-pro -p 20127:20127 -v 9router-data:/app/data 9router-pro
```

**Easypanel / VPS:** deploy from this GitHub repo's branch (the latest release branch, e.g. `pro34-release`, or `master`). Installs come from the repo, not from npm.

> Already running the original 9Router? Keep your providers, combos and keys — follow the [migration guide](./MIGRATION.md) (about two minutes, via backup export/import).

### First steps

1. Open the dashboard and log in (see above).
2. Add a provider — OAuth, free tier, or API key — on the **Providers** page.
3. Visit **Prompt Injection** and set your injections (global, per key, per model, per combo).
4. Create an API key on the **Endpoint** page and point your client or agent at `http://your-host:20127/v1`.

---

## 🌐 Providers & tools

Pro connects to **40+ providers and 100+ models** — OAuth (Google, Anthropic, OpenAI, Kiro, Antigravity, Zai, and more), free tiers (OpenCode Free, Gemini, Kiro, and more), API-key providers (OpenAI-compatible, Anthropic-compatible, and custom endpoints), and self-hosted models. Custom providers get their own section with auto-detected icons and a Test All button.

It speaks the **OpenAI-compatible `/v1` API**, so it drops in front of the tools you already use: **Claude Code, Cursor, Antigravity, Copilot, Codex, Gemini CLI, OpenCode, Cline, OpenClaw**, and any OpenAI-compatible client or agent — including Hermes-style setups (see [Built for agents](#-built-for-agents--hermes--friends)).

## 🛠️ Under the hood

- **Stack:** Next.js 16 / React 19, one app, one SQLite file. No database server, no Redis, no extra services — the same footprint class as upstream.
- **API:** OpenAI-compatible `/v1/chat/completions` and `/v1/models`, plus the dashboard's own `/api` routes. Overrides from the per-model editor are published through `/api/models` and `/v1/models`.
- **Token saving:** RTK and Headroom token savers are built in (inherited from upstream), plus Pro's own hot-path optimizations — snapshot-cached injection resolution and grouped system prompts.
- **Tested** — the Pro features ship with unit tests (5,198 passing in pro.34); the release gate is live deploy + live check + "stable" before any GitHub or npm release.

## 🤝 Contributing & support

Found a bug or an error? Pick whichever path is easiest — every report helps make 9Router Pro more stable for everyone:

- **GitHub Issue** — the official, recommended path: [open an issue](https://github.com/giienew/9router-pro/issues/new). Bugs, feature requests, and patch suggestions are all welcome; the pro.28–pro.31 releases were built from community suggestions.
- **Telegram owner** — [@Gieneticc](https://t.me/Gieneticc) for fast responses and direct discussion.
- **Send a fix** — write your proposed fix in a Markdown (`.md`) file and send it to the owner for review, or open a [pull request](https://github.com/giienew/9router-pro/pulls) directly.
- **WhatsApp** — [chat the owner](https://wa.me/6289505472234).
- **Community** — [Kryzen Team WhatsApp channel](https://whatsapp.com/channel/0029VbCtoYV8vd1MdaSmUg2l) for provider finds and updates.
- **Instagram** — [@ayogiakbar](https://instagram.com/ayogiakbar) · **Website** — [ayogiakbar.cv](https://ayogiakbar.cv)
- **Donate** — 9Router Pro is free and open source. If it helps your work, support via [Saweria](https://saweria.co/gienetic) keeps the updates coming.

⭐ **Star and fork this repo** so more people find 9Router Pro — and your router keeps getting better.

## 🙏 Acknowledgments

- **Allah SWT** — for the ease and smoothness in building this project.
- **KRYZEN TEAM** — for the support and the community behind Pro.
- **[decolua](https://github.com/decolua)** — creator of the original 9Router, which Pro is built on.
- **Every 9Router Pro user** — thank you for trusting 9Router Pro as your router. Every report, suggestion, and star helps build it better, day by day. You are all part of this journey.

## 📄 License

MIT — see [LICENSE](./LICENSE). Copyright (c) 2024-2026 decolua and contributors.
