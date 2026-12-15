// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getProxyHealthJobState, startProxyHealthJob } from "@/lib/network/proxyHealthJob";
import { checkDashboardThrottle, dashboardThrottleResponse, DASHBOARD_THROTTLE_MAX_TEST } from "@/lib/auth/dashboardThrottle";

const MAX_IDS = 10000;

// GET /api/proxy-pools/test-all - progress of the bulk health-check job
export async function GET() {
  return NextResponse.json(getProxyHealthJobState());
}

// POST /api/proxy-pools/test-all - start the job (optionally for selected ids)
// Body: { ids?: string[] } — omitted/empty means every pool.
export async function POST(request) {
  const throttle = checkDashboardThrottle(request, "proxy-pools/test-all", DASHBOARD_THROTTLE_MAX_TEST);
  if (!throttle.allowed) return dashboardThrottleResponse(throttle.retryAfterSec);
  let body = {};
  try {
    body = await request.json();
  } catch {
    // an empty body means "test everything"
  }
  const ids = Array.isArray(body?.ids)
    ? [...new Set(body.ids.filter((id) => typeof id === "string"))].slice(0, MAX_IDS)
    : undefined;
  try {
    const state = await startProxyHealthJob(ids);
    return NextResponse.json(state);
  } catch (error) {
    console.log("Error starting proxy health check:", error);
    return NextResponse.json({ error: "Failed to start health check" }, { status: 500 });
  }
}

// pro-origin:867748ad0407
const __PRO_ORIGIN_867748AD0407 = "9router-pro-by-gienetic:867748ad0407";
void __PRO_ORIGIN_867748AD0407;
