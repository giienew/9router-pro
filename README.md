<div align="center">

<img src="./public/banner-about-v1.webp" alt="9Router Pro by Gienetic × Kryzen Team" width="880" />

<br />

<img src="./public/logo-pro-v4.png" alt="9Router Pro" width="72" height="72" />
&nbsp;&nbsp;×&nbsp;&nbsp;
<img src="./public/kryzen-team-logo.webp" alt="Kryzen Team" width="72" height="72" />

# 9Router Pro

### One endpoint for every AI provider, model, and API key you own.

**Prompt Injection · per-key quotas & limits · fleet-grade fallback · JS + Go performance · a dashboard made to be shown off**

By **Gienetic × Kryzen Team**

[![GitHub stars](https://img.shields.io/github/stars/giienew/9router-pro?style=flat-square&logo=github&label=stars)](https://github.com/giienew/9router-pro/stargazers)
[![Latest release](https://img.shields.io/github/v/release/giienew/9router-pro?style=flat-square&logo=github&label=release)](https://github.com/giienew/9router-pro/releases)
[![npm version](https://img.shields.io/npm/v/9router-pro?style=flat-square&logo=npm&label=npm)](https://www.npmjs.com/package/9router-pro)
[![npm downloads](https://img.shields.io/npm/dm/9router-pro?style=flat-square&logo=npm&label=downloads)](https://www.npmjs.com/package/9router-pro)
[![Node.js](https://img.shields.io/badge/node-%E2%89%A522.23.4-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![License: MIT](https://img.shields.io/github/license/giienew/9router-pro?style=flat-square&label=license)](./LICENSE)

[Quick Start](#-quick-start) ·
[Features](#-features) ·
[Architecture](#-architecture--js--go) ·
[Screenshots](#-screenshots) ·
[Comparison](#-how-pro-compares) ·
[Community](#-community--support)

<img src="./images/pro-dashboard.png" alt="9Router Pro monitoring dashboard" width="860" />

<sub>Monitoring dashboard — live usage, provider health, key activity, and system status in one place.</sub>

</div>

---

## Why 9Router Pro?

9Router Pro is built for people who run AI access as a real service — **selling API keys, powering agents, or managing a large fleet of provider accounts** — not just for one personal chat client.

| 🎛️ Control | ⚡ Performance | 🛡️ Operations |
|---|---|---|
| Prompt Injection per user, model, combo, or globally | Optional Go sidecar on the hot chat path | Admin monitoring, spam ranking, IP controls & Prometheus metrics |
| Token quotas and rate limits per API key | Connection pooling + instant SSE flushing | Encrypted provider credentials at rest |
| Combos with sticky, instant failover | Docker memory caps — no 2–3 GB containers | Backup, restore, health checks & maintenance tools |

> Based on [9Router](https://github.com/decolua/9router) by decolua (MIT), rebuilt as a Pro edition for API sellers, AI agents, and large key fleets.

---

## 🆕 What's new in pro.43

- **Kryzen Team Free supply, uncut** — the community proxy's global daily cap is unlimited by default; the supplier controls quota on their own router. Per-IP anti-abuse limits stay.
- **Default Model optional** — adding an API key (Single or Bulk) to a compatible/custom provider no longer forces a default model. Blank = auto-detect all provider models.
- **Change Log current + guarded** — the dashboard modal always shows the shipped version first, enforced by a CI test.
- **Clearer errors** — an unreachable local server during key create/edit says so plainly instead of "Failed to fetch".

## 🆕 What's new in pro.42

- **Go Fase A** — the Go sidecar now serves dashboard static assets itself (immutable cache, gzip, ETag) and caches `/v1/models` per API key, so repeat catalog calls never touch Node and restricted keys never see another key's catalog. The Kryzen community proxy is rewritten in Go too, with the same limits and messages at a fraction of the memory.
- **Fold — hemat token output gede** — opt-in per API key: huge tool/log output becomes a deterministic digest with error anchors preserved (inspired by [unbloat](https://github.com/GaryChen21/unbloat), MIT). Default off, one toggle in Create/Edit key, savings tracked in Token Saver.
- **Per-model limits per API key** — token quota and/or RPM per model with an auto-detect model picker, so the popular model on a shared/bansos key cannot drain everything first. Exhausted models return a clean `429` and combos move to the next member.
- **Vision/Audio Adapter, fixed everywhere** — the adapter pool always joins the chain (including Fusion panels), pool models you chose are never silently dropped, and a media request is never closed with a blind answer before every capable model has been tried. Consistent across built-in, custom, and community providers.
- **Lighter UI** — per-card backdrop blur removed, analytics off the dashboard, no navigation prefetch storm, long-lived icon caching. Scroll stays smooth on low-end phones.
- **Professional quota messages** — API-key quota/limit errors in clear Indonesian with readable numbers and next steps, for token/cost quotas, daily caps, RPM/RPH/RPD/TPM, per-IP and per-model limits.
- **Kryzen Team Free, clearer** — combo picker shows all auto-detected Kryzen models, supply errors explain themselves and point to the supplier, and the provider page carries a **Kontak Nasir** button.
- **Observability & cache safety** — Prometheus metrics for Node and the Go sidecar, and the exact response cache is scoped per API key so one buyer can never replay another buyer's response.

<details>
<summary><strong>The 15 new providers</strong></summary>

<br />

Freepi · Malibu · Maikaverse · Bansos Gratis · Ascnd · QzRouter · 100M Seek · 60db · CanTrustAI · Easy GonkaAI · OneOver · Oxion · Poenix · Regolo · SmartsProxy

Adding a base URL that already exists attaches to the existing provider instead of creating a duplicate card.

</details>

---

## 🚀 Quick Start

### npm — recommended

```bash
npm install -g 9router-pro@latest
9router-pro
```

Open **http://localhost:20127**.

> **First login:** the default password is `9routerpro`. It works from localhost or your domain, and Pro forces you to change it on first login. You can also set `INITIAL_PASSWORD` before first boot to use your own from the start.

### Docker

```bash
git clone https://github.com/giienew/9router-pro.git
cd 9router-pro
docker compose up -d --build
```

The included Compose file caps memory at `1g` and sizes the Node heap from that limit. There is **no official Pro image on Docker Hub** — always build from this repo, or you will silently get the upstream original without Pro features.

**Easypanel / VPS:** deploy from this GitHub repo (`master` or the latest `proNN-release` branch).

### From source

```bash
git clone https://github.com/giienew/9router-pro.git
cd 9router-pro
npm install
npm run build
npm run start
```

### First steps

1. Log in and change the default password.
2. Add a provider on the **Providers** page — OAuth, free tier, API key, or a custom endpoint. Kryzen Team Free is ready immediately.
3. Create an API key on the **Endpoint** page and set its quota and limits.
4. Point your client or agent at `http://your-host:20127/v1`.
5. Optionally set **Prompt Injection** per user, model, combo, or globally.

> Already running the original 9Router? Keep your providers, combos, and keys — follow the [migration guide](./MIGRATION.md).

---

## 🏗️ Architecture — JS + Go

```mermaid
flowchart LR
    Client["Client / Agent / Buyer"] --> Go["Go sidecar<br/>pooling · SSE · guard"]
    Go --> Node["Node.js — the brain<br/>auth · quotas · combos · injection"]
    Node --> Providers["AI providers<br/>OAuth · API key · free tier · custom"]
    Node --> DB[("SQLite<br/>one file")]
```

- **Node.js** owns correctness: authentication, quotas, combos, Prompt Injection, provider selection, and the dashboard.
- **Go sidecar** (`tools/go-sidecar/`, optional) owns the hot path: connection pooling, instant SSE flushing, slow-client isolation, and a concurrency guard that sheds overload with `503 + Retry-After` instead of piling it onto Node.
- **No extra services.** No database server, no Redis — one app and a single SQLite file.
- Measured on our live box, health/chat-rejection throughput through the sidecar roughly doubled: **285–307 req/s vs 135–139 direct**.

---

## ✨ Features

### Prompt Injection

One injection per target, zero learning curve:

- **Global** — every chat request
- **Per user** — one persona per API key
- **Per model** — matched by the name clients call (combo, alias, or `provider/model`)
- **Per combo** — one prompt shared by every member, across fallback and rotation

Each injection is either a **single system prompt** (prepend or append) or a **chat script** — scripted user/bot turns inserted as a conversation that already happened. A request receives at most three injections, ordered global → user → model, applied wire-aware for OpenAI, Claude, Gemini, and Responses bodies. Injection is idempotent on retries and fails open: a broken injection never breaks a chat.

Built-in templates are read-only — copy or apply one to your own target yourself. Nothing is auto-applied.

### Selling API access

| Control | What it does |
|---|---|
| **Token quota** | Budget per key — 24h / 7d / 30d rolling window, or All time with Reset. Checked before every request; `429` at the limit. |
| **Key Limits** | Speed limit per key — requests/min, tokens/min, requests/hour, requests/day, max concurrent. `429 + Retry-After`, never reaches upstream. |
| **Shared or per-IP** | One budget for everyone holding the key, or a separate budget per IP. |
| **IP allow / block** | Per-key allowlist and blocklist, exact IP or IPv4 CIDR. Blocked wins. |
| **Live usage** | Usage line on every key card, coloured by that key's own setting. Search by name or key. |
| **Admin** | Per-key monitoring, spam/abuse ranking, IP blacklist, session revoke, login lockouts. |

Shape every key to the plan you sold — buyers upgrade by editing numbers, not by reissuing keys.

### Routing & fleet care

- **9Router Pro strategy** — *Sticky Last Active Instant Failover* at combo, connection, and global level. Always last in the dropdown, same order everywhere.
- **Balanced fallback** — health-tiered selection (clean → suspect → cooldown) with least-recently-used spreading, so one limited key stops poisoning a combo.
- **Anti-Flaky Guard** — empty bodies, truncated JSON, and wrong content types are retried against the next account instead of failing your chat.
- **Proxy Pools that maintain themselves** — server-side health check across every pool, one-click dead-pool cleanup, per-provider rotation over a hand-picked subset.
- **Per-model editor** — capabilities, context window, and max output per model, published through `/api/models` and `/v1/models`.
- **Live context windows** from compatible gateways' model feeds — real numbers, not static tables.
- **Providers, organized** — custom providers get their own section, an all-connections shelf, Test All in every section, server-side search and pagination for tens of thousands of connections, and auto-detected icons.

### Dashboard

- **Neumorphism in dark and light** — floating slabs, pill controls, spectrum charts, Nunito throughout. Dark is the default; both modes are first-class on phone and laptop.
- **Custom colours** — any hue, dark to light, with exact-colour readout.
- **Monitoring first** — VPS specs, fastest and most-used providers, most-used key, live totals and charts. Nothing fabricated.
- **34 languages**, with Indonesian **100% complete**.
- **About page inside the dashboard** — issue paths, contacts, community, and donate, one tap away.

### Security

- Provider credentials encrypted at rest with **AES-256-GCM** (`PRO_CREDENTIAL_KEY`).
- Router keys stored hashed; sessions revocable; logs redacted so no credential lands in a log line.
- Forced password change on first login; web password change requires the current password.
- Spam/abuse ranking with IP blacklist — blocked IPs get `403` before any provider call. The dashboard login is never blocked.

---

## 🤖 Built for agents

Pro is designed to sit in front of an AI agent (Hermes-style setups) as its single endpoint:

- **One base URL** — `https://your-host/v1`, every combo and model callable by name and listed in `/v1/models`, so model-switching menus just work.
- **Streaming + tool calls pass through** end to end.
- **The persona lives in the router, not the client** — switch models mid-flight and the injection follows.
- **Hand out keys safely** — a different injection and quota per agent.

It speaks the **OpenAI-compatible `/v1` API**, so it also drops in front of **Claude Code, Cursor, Antigravity, Copilot, Codex, Gemini CLI, OpenCode, Cline, OpenClaw**, and any OpenAI-compatible client.

**40+ providers, 100+ models** — OAuth, free tiers, API-key providers, custom OpenAI/Anthropic-compatible endpoints, and self-hosted models.

---

## 📸 Screenshots

<table>
  <tr>
    <td width="50%"><img src="./images/pro-endpoint.png" alt="Endpoint and API keys" /><br /><sub><strong>Endpoint &amp; Keys</strong> — per-key quotas, limits, and live usage.</sub></td>
    <td width="50%"><img src="./images/pro-providers.png" alt="Providers dashboard" /><br /><sub><strong>Providers</strong> — organized sections, Test All everywhere.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="./images/pro-combos.png" alt="Model combos with fallback" /><br /><sub><strong>Combos</strong> — one name, many members, instant failover.</sub></td>
    <td width="50%"><img src="./images/pro-prompt-injection.png" alt="Prompt Injection templates" /><br /><sub><strong>Prompt Injection</strong> — templates, injections, stack preview.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="./images/pro-usage.png" alt="Usage dashboard" /><br /><sub><strong>Usage</strong> — totals, latency, cached vs output tokens.</sub></td>
    <td width="50%"><img src="./images/pro-admin.png" alt="Admin overview" /><br /><sub><strong>Admin</strong> — traffic, provider health, per-key monitoring.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="./images/pro-light.png" alt="9Router Pro light mode" /><br /><sub><strong>Light mode</strong> — the same floating-slab language.</sub></td>
    <td width="50%"><img src="./images/pro-about.png" alt="9Router Pro About page" /><br /><sub><strong>About</strong> — support and community inside the dashboard.</sub></td>
  </tr>
</table>

---

## ⚖️ How Pro compares

### Pro vs the original and other forks

| | 9Router (original) | Typical forks | **9Router Pro** |
|---|---|---|---|
| Custom system prompts | ❌ | Per-model fields | ✅ Global + per-user + per-model + per-combo |
| Chat-script injection | ❌ | ❌ | ✅ |
| Per-key token quotas | ❌ (removed upstream) | ❌ | ✅ 24h / 7d / 30d / All time |
| Per-key rate limits | ❌ | ❌ | ✅ Shared or per-IP, `429 + Retry-After` |
| Admin, spam ranking, IP controls | ❌ | ❌ | ✅ |
| Credentials encrypted at rest | ❌ | ❌ | ✅ AES-256-GCM, keys hashed |
| Per-model editing | ❌ | ❌ | ✅ Capabilities, context, max output |
| Proxy-pool health check + cleanup | ❌ | ❌ | ✅ Server-side, all pools |
| Go sidecar on the hot path | ❌ | ❌ | ✅ Optional, idle-sleep capable |
| Indonesian dashboard | ⚠️ Has gaps | Varies | ✅ 100% complete |
| Extra services required | None | Sometimes | None |

### Pro (JS + Go) vs the Go port — measured, honestly

We benchmarked Pro against [9router-go](https://github.com/luqman-v1/9router-go) v1.9.18 on the same box with a copy of the same live database (December 2026). Neither wins everything:

| Measured | 9router-go | 9Router Pro | Winner |
|---|---|---|---|
| Cold startup to healthy | ~104 ms | ~1,300 ms | **Go, ~12×** |
| Idle memory | ~115 MB | Higher while active; a few MB in idle-sleep | **Go** active, **Pro** asleep |
| Real chat p50, same upstream | 233–244 ms | 289–396 ms | **Go, ~20–40%** — mostly upstream time either way |
| `GET /v1/models` | 5.2 req/s | 129 req/s | **Pro, ~25×** (60 s cache) |
| Prompt Injection, quotas, Admin, encrypted credentials | ❌ | ✅ | **Pro** |
| Single static binary | ✅ | Needs Node ≥ 22.23.4 | **Go** |

**Pick Go** for the smallest footprint and instant startup if you don't need Pro's selling/agent features. **Pick Pro** if you sell API access or run agents. Note that Go cannot use a Pro database as-is — switching is a migration, not a binary swap.

---

## 🛠️ Under the hood

- **Stack** — Next.js 16 / React 19, one app, one SQLite file, optional Go sidecar.
- **API** — OpenAI-compatible `/v1/chat/completions` and `/v1/models`, plus dashboard `/api` routes.
- **Token saving** — RTK and Headroom token savers built in, plus per-key opt-in **Fold** for huge tool results (digest concept inspired by [unbloat](https://github.com/GaryChen21/unbloat), MIT) and snapshot-cached injection resolution on the hot path.
- **Release discipline** — every release is deployed and checked live before it ships; update notifications follow this repo's releases.

---

## 💬 Community & support

Found a bug? Every report helps make 9Router Pro more stable for everyone.

| Path | Where |
|---|---|
| 🐛 Bug / feature request | [GitHub Issues](https://github.com/giienew/9router-pro/issues/new) — official and recommended |
| 🔧 Send a fix | [Pull request](https://github.com/giienew/9router-pro/pulls), or a Markdown `.md` file to the owner |
| 💬 Owner | [Telegram @Gieneticc](https://t.me/Gieneticc) · [WhatsApp](https://wa.me/6289505472234) |
| 👥 Community | [Kryzen Team WhatsApp channel](https://whatsapp.com/channel/0029VbCtoYV8vd1MdaSmUg2l) |
| 🌐 More | [Instagram @ayogiakbar](https://instagram.com/ayogiakbar) · [ayogiakbar.cv](https://ayogiakbar.cv) |
| ❤️ Donate | [Saweria](https://saweria.co/gienetic) — Pro is free and open source; support keeps updates coming |

⭐ **Star and fork this repo** so more people find 9Router Pro — and your router keeps getting better.

---

## 🙏 Acknowledgments

- **Allah SWT** — for the ease and smoothness in building this project.
- **KRYZEN TEAM** — for the support and the community behind Pro.
- **NasirXML** — supply behind Kryzen Team Free.
- **[decolua](https://github.com/decolua)** — creator of the original 9Router, which Pro is built on.
- **Every 9Router Pro user** — every report, suggestion, and star helps build it better, day by day.

---

<div align="center">

**9Router Pro** by **Gienetic × Kryzen Team**

MIT License — see [LICENSE](./LICENSE) · Copyright (c) 2024–2026 decolua and contributors

</div>
