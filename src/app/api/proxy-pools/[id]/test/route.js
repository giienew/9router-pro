import { NextResponse } from "next/server";
import { getProxyPoolById, updateProxyPool } from "@/models";
import { sanitizeProxyErrorText } from "@/lib/db/repos/proxyPoolsRepo";
import { testProxyUrl, testRelayUrl } from "@/lib/network/proxyTest";
import { checkDashboardThrottle, dashboardThrottleResponse, DASHBOARD_THROTTLE_MAX_TEST } from "@/lib/auth/dashboardThrottle";

const RELAY_TYPES = ["vercel", "cloudflare", "deno", "netlify"];

// POST /api/proxy-pools/[id]/test - Test proxy pool entry
export async function POST(request, { params }) {
  const throttle = checkDashboardThrottle(request, "proxy-pools/test", DASHBOARD_THROTTLE_MAX_TEST);
  if (!throttle.allowed) return dashboardThrottleResponse(throttle.retryAfterSec);
  try {
    const { id } = await params;
    const proxyPool = await getProxyPoolById(id);

    if (!proxyPool) {
      return NextResponse.json({ error: "Proxy pool not found" }, { status: 404 });
    }

    const result = RELAY_TYPES.includes(proxyPool.type)
      ? await testRelayUrl(proxyPool.proxyUrl)
      : await testProxyUrl({ proxyUrl: proxyPool.proxyUrl });
    const now = new Date().toISOString();
    const safeError = result.ok
      ? null
      : sanitizeProxyErrorText(result.error || `Proxy test failed with status ${result.status}`, proxyPool.proxyUrl);

    // opt46 (M2-proxy): a health test only records testStatus/lastTestedAt/
    // lastError — it must never flip the operator's manual isActive toggle.
    // A failed write must not hide the probe result from the operator.
    try {
      await updateProxyPool(id, {
        testStatus: result.ok ? "active" : "error",
        lastTestedAt: now,
        lastError: safeError,
      });
    } catch (error) {
      console.error("Failed to record proxy test result:", error);
    }

    return NextResponse.json({
      ok: result.ok,
      status: result.status,
      statusText: result.statusText || null,
      error: safeError,
      elapsedMs: result.elapsedMs || 0,
      testedAt: now,
    });
  } catch (error) {
    console.log("Error testing proxy pool:", error);
    return NextResponse.json({ error: "Failed to test proxy pool" }, { status: 500 });
  }
}
