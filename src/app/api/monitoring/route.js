// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import os from "node:os";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/db/driver.js";
import { getLatencyStats } from "@/lib/latencyStats.js";
import { getUsageStats } from "@/lib/usageDb";
import {
  getProviderConnections,
  getProxyPools,
  getApiKeys,
  getCombos,
  getProviderNodes,
} from "@/lib/localDb";
import { getProviderBreakerSnapshot } from "@/sse/services/providerBreaker.js";
import { AI_PROVIDERS, getProviderByAlias } from "@/shared/constants/providers";

export const dynamic = "force-dynamic";

// Short cache like the stats/latency routes: the monitoring page mounts
// twice under StrictMode and the stats build scans rollups + history.
const CACHE_TTL_MS = 5000;
let cache = null;

// Test/admin hook (pro.29): drop the cached monitoring payload so the
// Admin "Clear caches" action can actually clear it. Returns 1 when a
// cached payload was dropped, 0 when there was none.
export function __clearMonitoringCache() {
  const had = cache ? 1 : 0;
  cache = null;
  return had;
}

function memAvailableBytes() {
  try {
    const m = readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+)\s+kB/m);
    return m ? Number(m[1]) * 1024 : null;
  } catch {
    return null;
  }
}

function getDisk() {
  try {
    const out = execFileSync("df", ["-k", "/"], { encoding: "utf8", timeout: 5000 });
    const parts = out.trim().split("\n").pop().trim().split(/\s+/);
    const totalKb = Number(parts[1]);
    const usedKb = Number(parts[2]);
    const availKb = Number(parts[3]);
    if (!Number.isFinite(totalKb) || !totalKb) return null;
    return { totalBytes: totalKb * 1024, usedBytes: usedKb * 1024, availBytes: availKb * 1024 };
  } catch {
    return null;
  }
}

function countProxies(pools) {
  let n = 0;
  for (const pool of pools || []) {
    const url = pool?.proxyUrl || pool?.data?.proxyUrl || "";
    if (typeof url !== "string") continue;
    n += url.split(/[\s,;]+/).filter(Boolean).length;
  }
  return n;
}

export async function GET() {
  if (cache && Date.now() - cache.ts < CACHE_TTL_MS) {
    return NextResponse.json(cache.data, { headers: { "Cache-Control": "no-store" } });
  }
  try {
    const since7d = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();

    let system = null;
    try {
      const cpus = os.cpus() || [];
      system = {
        cpuModel: (cpus[0]?.model || "").replace(/\s+/g, " ").trim() || null,
        cpuCores: cpus.length || null,
        load: os.loadavg(),
        memTotalBytes: os.totalmem(),
        // Linux MemAvailable (free + reclaimable cache) — os.freemem()
        // alone makes RAM look nearly full on any busy VPS.
        memFreeBytes: memAvailableBytes() ?? os.freemem(),
        disk: getDisk(),
        uptimeSec: Math.floor(os.uptime()),
        appUptimeSec: Math.floor(process.uptime()),
        os: `${os.platform()} ${os.arch()}`,
        hostname: os.hostname(),
      };
    } catch {}

    let dbOk = true;
    let connections = [];
    let pools = [];
    let keys = [];
    let combos = [];
    let nodes = [];
    try {
      const adapter = await getAdapter();
      adapter.get("SELECT 1 AS one");
    } catch {
      dbOk = false;
    }
    try { connections = await getProviderConnections(); } catch {}
    try { pools = await getProxyPools({}); } catch {}
    try { keys = await getApiKeys(); } catch {}
    try { combos = await getCombos(); } catch {}
    try { nodes = await getProviderNodes(); } catch {}

    const providerNames = {};
    for (const node of nodes) if (node.id && node.name) providerNames[node.id] = node.name;
    // Returns null when the provider no longer exists (e.g. a deleted
    // custom node whose 7-day history still has samples) — callers skip
    // those rows instead of showing a raw "openai-compatible-chat-<uuid>".
    const resolveName = (id) => {
      if (providerNames[id]) return providerNames[id];
      const cfg = getProviderByAlias(id) || AI_PROVIDERS[id];
      return cfg?.name || null;
    };

    let fastest = null;
    try {
      const db = await getAdapter();
      const latency = await getLatencyStats(db, since7d);
      const entries = Object.entries(latency?.byProvider || {})
        .map(([id, v]) => ({ id, name: resolveName(id), samples: v.samples || 0, p50: v.totalP50 }))
        .filter((e) => Number.isFinite(e.p50) && e.samples > 0 && e.name);
      const reliable = entries.filter((e) => e.samples >= 5);
      const pool = reliable.length ? reliable : entries;
      pool.sort((a, b) => a.p50 - b.p50);
      if (pool.length) {
        fastest = { id: pool[0].id, name: pool[0].name, p50Ms: Math.round(pool[0].p50), samples: pool[0].samples };
      }
    } catch {}

    let mostUsed = null;
    let mostUsedKey = null;
    try {
      const usage = await getUsageStats("7d");
      const entries = Object.entries(usage?.byProvider || {})
        .map(([id, d]) => ({
          id,
          name: resolveName(id),
          requests: d.requests || 0,
          tokens: (d.promptTokens || 0) + (d.completionTokens || 0),
        }))
        .filter((e) => e.requests > 0 && e.name);
      entries.sort((a, b) => b.requests - a.requests);
      if (entries.length) {
        mostUsed = {
          id: entries[0].id,
          name: entries[0].name,
          requests: entries[0].requests,
          tokens: entries[0].tokens,
          sharePct: usage.totalRequests ? Math.round((entries[0].requests / usage.totalRequests) * 100) : null,
        };
      }
      // Most-used API key: name + masked id only — a raw key value must
      // never leave the server (usage stats already mask it). Local
      // no-key traffic is not a key, so it is excluded.
      const keyEntries = Object.values(usage?.byApiKey || {})
        .map((d) => ({
          name: d.keyName || d.apiKeyMasked || null,
          provider: d.provider || null,
          requests: d.requests || 0,
          tokens: (d.promptTokens || 0) + (d.completionTokens || 0),
          isLocal: d.apiKeyKey === "local-no-key",
        }))
        .filter((e) => e.requests > 0 && !e.isLocal && e.name);
      keyEntries.sort((a, b) => b.requests - a.requests);
      if (keyEntries.length) {
        mostUsedKey = {
          name: keyEntries[0].name,
          provider: keyEntries[0].provider,
          requests: keyEntries[0].requests,
          tokens: keyEntries[0].tokens,
          sharePct: usage.totalRequests ? Math.round((keyEntries[0].requests / usage.totalRequests) * 100) : null,
        };
      }
    } catch {}

    // Provider with the most API keys (opt83): count providerConnections
    // per provider from the already-loaded list — no new DB query. Only
    // counts leave the server (names + numbers, never key values).
    let mostKeys = null;
    try {
      const byProvider = new Map();
      for (const c of connections) {
        const id = c?.provider || "unknown";
        const entry = byProvider.get(id) || { id, total: 0, active: 0 };
        entry.total += 1;
        if (c.isActive !== false) entry.active += 1;
        byProvider.set(id, entry);
      }
      const ranked = [...byProvider.values()]
        .map((e) => ({ ...e, name: resolveName(e.id) }))
        .filter((e) => e.name)
        .sort((a, b) => b.total - a.total);
      if (ranked.length && ranked[0].total > 0) {
        mostKeys = {
          id: ranked[0].id,
          name: ranked[0].name,
          total: ranked[0].total,
          active: ranked[0].active,
          sharePct: connections.length ? Math.round((ranked[0].total / connections.length) * 100) : null,
        };
      }
    } catch {}

    let breakersOpen = 0;
    try {
      for (const b of Object.values(getProviderBreakerSnapshot())) {
        if (b.state === "open") breakersOpen += 1;
      }
    } catch {}

    const data = {
      system,
      providers: {
        total: connections.length,
        active: connections.filter((c) => c.isActive !== false).length,
      },
      proxies: {
        pools: pools.length,
        activePools: pools.filter((p) => p.isActive === true).length,
        totalProxies: countProxies(pools),
      },
      combos: { total: combos.length },
      keys: { total: keys.length },
      fastest,
      mostUsed,
      mostUsedKey,
      mostKeys,
      providerNames,
      health: { db: dbOk ? "ok" : "error", breakersOpen },
    };
    cache = { ts: Date.now(), data };
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "failed" }, { status: 500 });
  }
}

// pro-origin:00602f301a6d
const __PRO_ORIGIN_00602F301A6D = "9router-pro-by-gienetic:00602f301a6d";
void __PRO_ORIGIN_00602F301A6D;
