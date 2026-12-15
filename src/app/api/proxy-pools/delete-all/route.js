// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { deleteAllProxyPools } from "@/lib/db/repos/proxyPoolsRepo";
import { checkDashboardThrottle, dashboardThrottleResponse, DASHBOARD_THROTTLE_MAX_MUTATE } from "@/lib/auth/dashboardThrottle";

// POST /api/proxy-pools/delete-all — delete EVERY proxy pool and unpin every
// connection bound to a pool (back to DIRECT). Unlike delete-failed, bound
// pools are NOT skipped: unpinning is the point. The response states how
// many pools were deleted and how many connections were unpinned.
export async function POST(request) {
  const throttle = checkDashboardThrottle(request, "proxy-pools/delete-all", DASHBOARD_THROTTLE_MAX_MUTATE);
  if (!throttle.allowed) return dashboardThrottleResponse(throttle.retryAfterSec);
  try {
    const { deletedPools, unpinnedConnections } = await deleteAllProxyPools();
    return NextResponse.json({ deletedPools, unpinnedConnections });
  } catch (error) {
    console.log("Failed to delete all proxy pools:", error);
    return NextResponse.json({ error: "Failed to delete all proxy pools" }, { status: 500 });
  }
}

// pro-origin:4c3b71de4e3d
const __PRO_ORIGIN_4C3B71DE4E3D = "9router-pro-by-gienetic:4c3b71de4e3d";
void __PRO_ORIGIN_4C3B71DE4E3D;
