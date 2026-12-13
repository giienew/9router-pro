import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/apiError";
import { createProxyPool } from "@/models";
import { toPublicProxyPool } from "@/lib/db/repos/proxyPoolsRepo";
import { checkDashboardThrottle, dashboardThrottleResponse, DASHBOARD_THROTTLE_MAX_MUTATE } from "@/lib/auth/dashboardThrottle";

const DENO_V2_API = "https://api.deno.com/v2";

const DENO_RELAY_CODE = `Deno.serve(async (request) => {
  const target = request.headers.get("x-relay-target");
  const relayPath = request.headers.get("x-relay-path") || "/";

  if (!target) {
    return new Response(JSON.stringify({ error: "Missing x-relay-target header" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }

  const targetUrl = target.replace(/\\/$/, "") + relayPath;
  const newHeaders = new Headers(request.headers);
  newHeaders.delete("x-relay-target");
  newHeaders.delete("x-relay-path");
  newHeaders.delete("host");

  const init = {
    method: request.method,
    headers: newHeaders,
  };

  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
    init.duplex = "half";
  }

  try {
    const response = await fetch(targetUrl, init);
    return new Response(response.body, {
      status: response.status,
      headers: response.headers,
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: "Relay request failed" }), {
      status: 502,
      headers: { "content-type": "application/json" },
    });
  }
});`;

export async function POST(request) {
  const throttle = checkDashboardThrottle(request, "proxy-pools/deno-deploy", DASHBOARD_THROTTLE_MAX_MUTATE);
  if (!throttle.allowed) return dashboardThrottleResponse(throttle.retryAfterSec);
  try {
    const body = await request.json();
    const denoToken = typeof body.denoToken === "string" ? body.denoToken.trim() : "";
    const orgDomain = typeof body.orgDomain === "string" ? body.orgDomain.trim().toLowerCase() : "";
    const projectName = (typeof body.projectName === "string" ? body.projectName.trim().toLowerCase() : "") || `relay-${Date.now().toString(36)}`;

    if (!orgDomain) {
      return NextResponse.json({ error: "Organization domain is required" }, { status: 400 });
    }

    if (!/^[a-z0-9][a-z0-9-]*$/.test(projectName) || projectName.length > 63) {
      return NextResponse.json({ error: "App name must be lowercase letters, numbers and hyphens" }, { status: 400 });
    }
    if (!/^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*$/.test(orgDomain)) {
      return NextResponse.json({ error: "Organization domain is not valid" }, { status: 400 });
    }
    if (!denoToken) {
      return NextResponse.json({ error: "Deno Deploy API token is required" }, { status: 400 });
    }

    const headers = {
      Authorization: `Bearer ${denoToken}`,
      "Content-Type": "application/json",
    };

    const createAppRes = await fetch(`${DENO_V2_API}/apps`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        slug: projectName,
        labels: { "custom.kind": "9router-relay" },
        config: {
          install: "deno install",
          runtime: {
            type: "dynamic",
            entrypoint: "main.ts",
          },
        },
      }),
      signal: AbortSignal.timeout(30000),
    });

    if (!createAppRes.ok) {
      const text = (await createAppRes.text().catch(() => "")).slice(0, 300);
      if (createAppRes.status === 409) {
        return NextResponse.json(
          { error: `App "${projectName}" already exists. Choose a different name.` },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: `Failed to create app (${createAppRes.status}): ${text}` },
        { status: createAppRes.status }
      );
    }

    const app = await createAppRes.json();

    const deployRes = await fetch(`${DENO_V2_API}/apps/${encodeURIComponent(app.id)}/deploy`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        assets: {
          "main.ts": {
            kind: "file",
            content: DENO_RELAY_CODE,
            encoding: "utf-8",
          },
        },
      }),
      signal: AbortSignal.timeout(30000),
    });

    if (!deployRes.ok) {
      const text = (await deployRes.text().catch(() => "")).slice(0, 300);
      console.error("Deno Deploy error:", deployRes.status, text);
      await fetch(`${DENO_V2_API}/apps/${encodeURIComponent(app.id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${denoToken}` },
        signal: AbortSignal.timeout(15000),
      }).catch(() => {});
      return NextResponse.json(
        { error: `Deploy failed (${deployRes.status}): ${text}` },
        { status: deployRes.status }
      );
    }

    const revision = await deployRes.json();
    const revisionId = revision.id;

    let status = revision.status;
    let attempts = 0;
    const maxAttempts = 30; // 30 * 2s = 60s max
    while (status === "queued" || status === "building") {
      if (attempts >= maxAttempts) {
        throw new Error("Deploy timed out after 60 seconds");
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const statusRes = await fetch(`${DENO_V2_API}/revisions/${encodeURIComponent(revisionId)}`, {
        headers: { Authorization: `Bearer ${denoToken}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!statusRes.ok) break;
      const statusData = await statusRes.json();
      status = statusData.status;
      attempts++;
    }

    if (status !== "succeeded") {
      await fetch(`${DENO_V2_API}/apps/${encodeURIComponent(app.id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${denoToken}` },
        signal: AbortSignal.timeout(15000),
      }).catch(() => {});
      return NextResponse.json(
        { error: `Deploy failed with status: ${status}` },
        { status: 500 }
      );
    }

    const orgSlug = orgDomain.split(".")[0];
    const deployUrl = `https://${projectName}.${orgSlug}.deno.net`;
    console.log("Deno deployUrl:", deployUrl);

    const proxyPool = await createProxyPool({
      name: projectName,
      proxyUrl: deployUrl,
      type: "deno",
      noProxy: "",
      isActive: true,
      strictProxy: false,
    });

    return NextResponse.json({ proxyPool: toPublicProxyPool(proxyPool), deployUrl }, { status: 201 });
  } catch (error) {
    console.log("Error deploying Deno Deploy relay:", error);
    return apiErrorResponse(error, { code: "deno_deploy_failed", message: "Deploy failed" });
  }
}