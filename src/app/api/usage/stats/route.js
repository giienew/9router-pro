import { NextResponse } from "next/server";
import { getUsageStats } from "@/lib/usageDb";

const VALID_PERIODS = new Set(["today", "24h", "7d", "30d", "month", "60d", "all", "custom"]);
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDateKey(key) {
  if (!DATE_KEY_RE.test(key)) return false;
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

// Short-lived cache: the dashboard polls this on every period switch and
// mount, and a full stats build scans rollups + history. 5s is invisible
// to the user (SSE covers realtime) and absorbs duplicate calls.
const CACHE_TTL_MS = 5000;
const CACHE_MAX_ENTRIES = 32;
const cache = new Map();

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get("period") || "7d";

    if (!VALID_PERIODS.has(period)) {
      return NextResponse.json({ error: "Invalid period" }, { status: 400 });
    }

    let range = null;
    if (period === "custom") {
      const start = searchParams.get("start") || "";
      const end = searchParams.get("end") || "";
      if (!isRealDateKey(start) || !isRealDateKey(end) || start > end) {
        return NextResponse.json({ error: "Custom period needs start and end dates (YYYY-MM-DD, start <= end)" }, { status: 400 });
      }
      range = { startKey: start, endKey: end };
    }

    const cacheKey = `${period}|${range?.startKey || ""}|${range?.endKey || ""}`;
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      return NextResponse.json(hit.data);
    }

    const stats = await getUsageStats(period, range);
    // Bounded: custom ranges mint one key per date pair, each holding a
    // full stats payload — evict oldest beyond the cap.
    cache.delete(cacheKey);
    cache.set(cacheKey, { ts: Date.now(), data: stats });
    while (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
    return NextResponse.json(stats);
  } catch (error) {
    console.error("[API] Failed to get usage stats:", error);
    return NextResponse.json({ error: "Failed to fetch usage stats" }, { status: 500 });
  }
}
