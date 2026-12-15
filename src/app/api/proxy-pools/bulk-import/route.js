// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { bulkCreateProxyPools } from "@/lib/db/repos/proxyPoolsRepo";
import { checkDashboardThrottle, dashboardThrottleResponse, DASHBOARD_THROTTLE_MAX_MUTATE } from "@/lib/auth/dashboardThrottle";

const MAX_ENTRIES = 5000;

// POST /api/proxy-pools/bulk-import — create many pools in one request.
// Body: { entries: [{ name, proxyUrl }] }. Dedupe (against existing pools
// and within the batch) and validation happen server-side in one
// transaction; the browser no longer downloads every pool (with
// credentials) to dedupe, nor fires one POST per line.
export async function POST(request) {
  const throttle = checkDashboardThrottle(request, "proxy-pools/bulk-import", DASHBOARD_THROTTLE_MAX_MUTATE);
  if (!throttle.allowed) return dashboardThrottleResponse(throttle.retryAfterSec);
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const entries = Array.isArray(body?.entries) ? body.entries : null;
  if (!entries || entries.length === 0) {
    return NextResponse.json({ error: "entries is required" }, { status: 400 });
  }
  if (entries.length > MAX_ENTRIES) {
    return NextResponse.json({ error: `Too many entries (max ${MAX_ENTRIES} per import)` }, { status: 400 });
  }
  try {
    const result = await bulkCreateProxyPools(entries);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    console.log("Error bulk importing proxy pools:", error);
    return NextResponse.json({ error: "Failed to bulk import proxy pools" }, { status: 500 });
  }
}

// pro-origin:ffabae46f3de
const __PRO_ORIGIN_FFABAE46F3DE = "9router-pro-by-gienetic:ffabae46f3de";
void __PRO_ORIGIN_FFABAE46F3DE;
