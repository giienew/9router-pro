// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { deleteProxyPoolsByIds, getProxyPools } from "@/lib/db/repos/proxyPoolsRepo";
import { getBoundProxyPoolIds } from "@/lib/db/repos/connectionsRepo";
import { checkDashboardThrottle, dashboardThrottleResponse, DASHBOARD_THROTTLE_MAX_MUTATE } from "@/lib/auth/dashboardThrottle";

// POST /api/proxy-pools/delete-failed — delete every pool whose last test
// failed (testStatus "error"). Pools still bound to a connection are skipped,
// mirroring the single-pool delete rule.
export async function POST(request) {
  const throttle = checkDashboardThrottle(request, "proxy-pools/delete-failed", DASHBOARD_THROTTLE_MAX_MUTATE);
  if (!throttle.allowed) return dashboardThrottleResponse(throttle.retryAfterSec);
  try {
    const failed = await getProxyPools({ testStatus: "error" });
    if (!failed.length) {
      return NextResponse.json({ deleted: 0, skippedBound: 0 });
    }
    const bound = new Set(await getBoundProxyPoolIds());
    const deletable = failed.filter((p) => !bound.has(p.id)).map((p) => p.id);
    const deleted = await deleteProxyPoolsByIds(deletable);
    return NextResponse.json({ deleted, skippedBound: failed.length - deletable.length });
  } catch (error) {
    console.log("Failed to delete failed proxy pools:", error);
    return NextResponse.json({ error: "Failed to delete failed proxy pools" }, { status: 500 });
  }
}

// pro-origin:e6dbf3ef8693
const __PRO_ORIGIN_E6DBF3EF8693 = "9router-pro-by-gienetic:e6dbf3ef8693";
void __PRO_ORIGIN_E6DBF3EF8693;
