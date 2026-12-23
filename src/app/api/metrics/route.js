// GET /api/metrics — Prometheus text exposition (9Router Pro).
// Auth is enforced by dashboardGuard: dashboard session / CLI token, or
// a Bearer METRICS_TOKEN when that env is set (for Prometheus scrapers).
// Never public: fleet sizes and usage totals are operator data.
// DB gauges are COUNT/aggregate queries cached 10s, so a 15s scrape
// interval costs almost nothing even with tens of thousands of rows.
import pkg from "../../../../package.json" with { type: "json" };
import { getAdapter } from "@/lib/db/driver.js";
import { getProviderBreakerSnapshot } from "@/sse/services/providerBreaker.js";
import { renderPrometheusMetrics } from "@/lib/prometheusMetrics.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DB_TTL_MS = 10_000;
let dbCache = null;
let dbCachedAt = 0;

function count(db, sql, params = []) {
  try {
    return Number(db.get(sql, params)?.c ?? 0) || 0;
  } catch {
    return 0; // table absent on a legacy DB: report 0, never 500 a scrape
  }
}

async function collectDbGauges() {
  if (dbCache && Date.now() - dbCachedAt < DB_TTL_MS) return dbCache;
  const gauges = {
    dbUp: false,
    connectionsTotal: 0,
    connectionsActive: 0,
    apiKeysTotal: 0,
    apiKeysActive: 0,
    combos: 0,
    proxyPools: 0,
    cacheExactEntries: 0,
    cacheSemanticEntries: 0,
    usageTodayRequests: 0,
    usageTodayTokens: 0,
    usageTodayCostUsd: 0,
  };
  try {
    const db = await getAdapter();
    db.get("SELECT 1 AS one");
    gauges.dbUp = true;
    const nowIso = new Date().toISOString();
    const dayStart = `${nowIso.slice(0, 10)}T00:00:00.000Z`;
    gauges.connectionsTotal = count(db, "SELECT COUNT(*) AS c FROM providerConnections");
    gauges.connectionsActive = count(db, "SELECT COUNT(*) AS c FROM providerConnections WHERE isActive IS NULL OR isActive != 0");
    gauges.apiKeysTotal = count(db, "SELECT COUNT(*) AS c FROM apiKeys");
    gauges.apiKeysActive = count(db, "SELECT COUNT(*) AS c FROM apiKeys WHERE isActive IS NULL OR isActive != 0");
    gauges.combos = count(db, "SELECT COUNT(*) AS c FROM combos");
    gauges.proxyPools = count(db, "SELECT COUNT(*) AS c FROM proxyPools");
    gauges.cacheExactEntries = count(db, "SELECT COUNT(*) AS c FROM responseCache WHERE expiresAt >= ?", [nowIso]);
    gauges.cacheSemanticEntries = count(db, "SELECT COUNT(*) AS c FROM semanticCache WHERE expiresAt >= ?", [nowIso]);
    try {
      const row = db.get(
        `SELECT COUNT(*) AS requests,
                COALESCE(SUM(COALESCE(promptTokens,0) + COALESCE(completionTokens,0)), 0) AS tokens,
                COALESCE(SUM(COALESCE(cost,0)), 0) AS cost
         FROM usageHistory WHERE timestamp >= ?`,
        [dayStart],
      );
      gauges.usageTodayRequests = Number(row?.requests ?? 0) || 0;
      gauges.usageTodayTokens = Number(row?.tokens ?? 0) || 0;
      gauges.usageTodayCostUsd = Number(row?.cost ?? 0) || 0;
    } catch {}
  } catch {
    // dbUp stays false; the scrape still returns process gauges.
  }
  dbCache = gauges;
  dbCachedAt = Date.now();
  return gauges;
}

export async function GET() {
  const mem = process.memoryUsage();
  const breakers = { open: 0, halfOpen: 0, preTrip: 0 };
  try {
    for (const b of Object.values(getProviderBreakerSnapshot())) {
      if (b.state === "open") breakers.open += 1;
      else if (b.state === "half-open") breakers.halfOpen += 1;
      else if (b.state === "closed" && (b.failuresInWindow || 0) > 0) breakers.preTrip += 1;
    }
  } catch {}
  const dbGauges = await collectDbGauges();
  const body = renderPrometheusMetrics({
    version: pkg.version,
    uptimeSeconds: Math.floor(process.uptime()),
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    heapTotalBytes: mem.heapTotal,
    breakersOpen: breakers.open,
    breakersHalfOpen: breakers.halfOpen,
    breakersPreTrip: breakers.preTrip,
    ...dbGauges,
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
