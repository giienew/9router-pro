// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/db/driver.js";
import { getLatencyStats } from "@/lib/latencyStats.js";
import { isObservabilityEnabled } from "@/lib/usageDb";

export const dynamic = "force-dynamic";

const PERIOD_MS = { "24h": 24 * 3600 * 1000, "7d": 7 * 24 * 3600 * 1000, "30d": 30 * 24 * 3600 * 1000 };
const VALID_PERIODS = new Set([...Object.keys(PERIOD_MS), "month"]);

// Test/admin hook (pro.29): drop the cached latency payloads so the Admin
// "Clear caches" action can actually clear them. Returns periods cleared.
export function __clearLatencyCache() {
  const n = cache.size;
  cache.clear();
  return n;
}

// Month-to-date: details since local midnight on the 1st of this month.
function monthStartIso() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), 1).toISOString();
}

// m8: short cache like the stats route — the latency build parses up to
// 5,000 detail blobs per call, and the card refetches on every period
// change. 5s is invisible (the card shows aggregates, not live rows).
const CACHE_TTL_MS = 5000;
const cache = new Map();

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get("period") || "7d";
    // An unknown period used to fall through to all-time stats AND mint a
    // permanent cache entry per distinct string (unbounded Map growth).
    if (!VALID_PERIODS.has(period)) {
      return NextResponse.json({ error: "Invalid period" }, { status: 400 });
    }
    const hit = cache.get(period);
    let stats;
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      stats = hit.data;
    } else {
      const since = period === "month" ? monthStartIso() : PERIOD_MS[period] ? new Date(Date.now() - PERIOD_MS[period]).toISOString() : null;
      const db = await getAdapter();
      stats = await getLatencyStats(db, since);
      cache.set(period, { ts: Date.now(), data: stats });
    }
    // m4: the card needs to know whether details are even recorded, so
    // its empty state can say so (same flag the Details tab already uses).
    const observabilityEnabled = await isObservabilityEnabled();
    return NextResponse.json({ period, ...stats, observabilityEnabled }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[API] Failed to get latency stats:", e);
    return NextResponse.json({ error: "Failed to fetch latency stats" }, { status: 500 });
  }
}

// pro-origin:8a8f943db7ea
const __PRO_ORIGIN_8A8F943DB7EA = "9router-pro-by-gienetic:8a8f943db7ea";
void __PRO_ORIGIN_8A8F943DB7EA;
