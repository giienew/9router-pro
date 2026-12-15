// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { bulkSetProxyPoolsActive, deleteProxyPoolsByIds } from "@/lib/db/repos/proxyPoolsRepo";
import { getBoundProxyPoolIds } from "@/lib/db/repos/connectionsRepo";
import { checkDashboardThrottle, dashboardThrottleResponse, DASHBOARD_THROTTLE_MAX_MUTATE } from "@/lib/auth/dashboardThrottle";

const MAX_IDS = 10000;

// POST /api/proxy-pools/bulk — one request for a dashboard bulk action
// instead of one PUT/DELETE per pool (1000 sequential requests from a
// phone). Body: { ids: string[], isActive: boolean } to activate /
// deactivate, or { ids: string[], delete: true } to delete. Delete keeps
// the single-pool rule: pools still bound to a connection are skipped.
export async function POST(request) {
  const throttle = checkDashboardThrottle(request, "proxy-pools/bulk", DASHBOARD_THROTTLE_MAX_MUTATE);
  if (!throttle.allowed) return dashboardThrottleResponse(throttle.retryAfterSec);
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const ids = Array.isArray(body?.ids)
    ? [...new Set(body.ids.filter((id) => typeof id === "string" && id))]
    : [];
  if (ids.length === 0) {
    return NextResponse.json({ error: "ids is required" }, { status: 400 });
  }
  if (ids.length > MAX_IDS) {
    return NextResponse.json({ error: `Too many ids (max ${MAX_IDS})` }, { status: 400 });
  }
  try {
    if (body.delete === true) {
      const bound = new Set(await getBoundProxyPoolIds());
      const deletable = ids.filter((id) => !bound.has(id));
      const deleted = await deleteProxyPoolsByIds(deletable);
      return NextResponse.json({ deleted, skippedBound: ids.length - deletable.length });
    }
    if (typeof body.isActive === "boolean") {
      const changed = await bulkSetProxyPoolsActive(ids, body.isActive);
      return NextResponse.json({ changed, isActive: body.isActive });
    }
    return NextResponse.json({ error: "isActive or delete is required" }, { status: 400 });
  } catch (error) {
    console.log("Error in proxy pools bulk action:", error);
    return NextResponse.json({ error: "Failed to apply bulk action" }, { status: 500 });
  }
}

// pro-origin:d9b71c7e7d82
const __PRO_ORIGIN_D9B71C7E7D82 = "9router-pro-by-gienetic:d9b71c7e7d82";
void __PRO_ORIGIN_D9B71C7E7D82;
