// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getApiKeyById, isKeyExpired } from "@/lib/localDb";
import { getInternalHeaders } from "@/app/api/models/test/ping";
import { checkDashboardThrottle, DASHBOARD_THROTTLE_MAX_TEST } from "@/lib/auth/dashboardThrottle";
import { enforceKeyAccess } from "@/sse/services/keyAccess.js";
import { UPDATER_CONFIG } from "@/shared/constants/config";

// POST /api/prompt-injection/test — run one injection-test prompt through /v1, server-side.
//
// Why this endpoint exists (pro.29 regression): router API keys are hashed
// at rest and /api/keys only ever returns keyMasked/last4, so the browser
// can no longer hold a usable client key. The injection tester used to call
// /v1 directly with the selected key's raw value, which left its Run test
// button permanently disabled (selectedKey.key is undefined). This endpoint
// runs the request server-side with the internal service token — the same
// pattern as the dashboard model test in ../models/test/ping.js — so the raw
// key and the internal token never leave the server. Dashboard-gated by the
// middleware (deny-by-default for /api/*), plus the per-IP dashboard
// throttle below.
//
// The chosen keyId is still validated (must exist + be active + not
// expired) and, when the key is restricted, its model allow-list is
// enforced with the same gate the /v1 handlers use. Two honest limits of
// the internal-token call, matching the model test: the key's token quotas
// / per-model rate limits do not apply to the test call, and usage is not
// attributed to the key (the internal token is unrestricted and
// unresolvable to a key record).
export async function POST(request) {
  const throttle = checkDashboardThrottle(request, "prompt-injection/test", DASHBOARD_THROTTLE_MAX_TEST);
  if (!throttle.allowed) {
    return NextResponse.json(
      { error: "Too many tests. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(throttle.retryAfterSec) } }
    );
  }
  try {
    const { keyId, model, prompt } = await request.json().catch(() => ({}));
    if (!keyId || typeof keyId !== "string") {
      return NextResponse.json({ error: "keyId required" }, { status: 400 });
    }
    if (!model || typeof model !== "string" || !model.trim()) {
      return NextResponse.json({ error: "Model required" }, { status: 400 });
    }
    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      return NextResponse.json({ error: "Prompt required" }, { status: 400 });
    }
    // Bound the proxy inputs: this is a one-question tester, not a chat
    // relay — an unbounded prompt/model/keyId only wastes upstream quota.
    if (prompt.length > 20000 || model.trim().length > 300 || keyId.length > 200) {
      return NextResponse.json({ error: "Test input too long" }, { status: 400 });
    }
    const record = await getApiKeyById(keyId);
    if (!record) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }
    if (!record.isActive) {
      return NextResponse.json({ error: "Key is disabled" }, { status: 400 });
    }
    // A6: an expired key must not serve through this server-side proxy
    // either. /v1 enforces expiry in validateApiKey(), but this proxy
    // authenticates with the internal token instead, so the record's
    // expiry has to be enforced here before proxying.
    if (isKeyExpired(record.expiresAt)) {
      return NextResponse.json({ error: "Key is expired" }, { status: 403 });
    }
    // Restricted keys keep their allow-list even on a test call.
    if (record.access?.restricted) {
      const ctx = {
        keyId: record.id,
        keyName: record.name || record.id,
        allow: record.access.allow || [],
        _sets: null,
      };
      const denied = await enforceKeyAccess(ctx, model.trim());
      if (denied) return denied;
    }
    const headers = await getInternalHeaders();
    const baseUrl = `http://127.0.0.1:${process.env.PORT || UPDATER_CONFIG.appPort}`;
    const res = await fetch(`${baseUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: model.trim(),
        stream: false,
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(60000),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) {
      const detail = json?.error?.message || json?.error || `HTTP ${res.status}`;
      return NextResponse.json(
        { error: typeof detail === "string" ? detail : JSON.stringify(detail) },
        { status: res.status || 502 }
      );
    }
    return NextResponse.json(json);
  } catch (err) {
    const isTimeout = err?.name === "TimeoutError" || /timed out|timeout/i.test(err?.message || "");
    return NextResponse.json({
      error: isTimeout
        ? "Test timed out after 60s — the provider may simply be slow; this is not proof the model is dead."
        : (err?.message || "Test failed"),
    }, { status: 500 });
  }
}

// pro-origin:e58c120b34a1
const __PRO_ORIGIN_E58C120B34A1 = "9router-pro-by-gienetic:e58c120b34a1";
void __PRO_ORIGIN_E58C120B34A1;
