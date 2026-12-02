import { NextResponse } from "next/server";
import { getApiKeyById, isKeyExpired } from "@/lib/localDb";
import { getInternalHeaders } from "@/app/api/models/test/ping";
import { checkDashboardThrottle, DASHBOARD_THROTTLE_MAX_TEST } from "@/lib/auth/dashboardThrottle";
import { enforceKeyAccess } from "@/sse/services/keyAccess.js";
import { UPDATER_CONFIG } from "@/shared/constants/config";

// POST /api/basic-chat/completions — stream one Basic Chat turn through /v1, server-side.
//
// Why this endpoint exists (pro.29 regression): router API keys are hashed
// at rest and /api/keys only ever returns keyMasked/last4, so the browser
// can no longer hold a usable client key. Basic Chat used to call /v1
// directly with the selected key's raw value, which left its key list
// permanently empty (data.keys.filter(k => k?.key)) and its sends
// unauthenticated (Authorization header omitted, requireApiKey defaults
// true → 401). This endpoint runs the request server-side with the internal
// service token — the same pattern as POST /api/prompt-injection/test and
// the dashboard model test in ../models/test/ping.js — so the raw key and
// the internal token never leave the server. Dashboard-gated by the
// middleware (deny-by-default for /api/*), plus the per-IP dashboard
// throttle below. Unlike the tester, this endpoint STREAMS: the upstream
// SSE body is forwarded as-is, so the client's existing data:-line parser
// works unchanged.
//
// The chosen keyId is still validated (must exist + be active + not
// expired) and, when the key is restricted, its model allow-list is
// enforced with the same gate the /v1 handlers use. Two honest limits of
// the internal-token call, matching the model test: the key's token quotas
// / per-model rate limits do not apply to the chat call, and usage is not
// attributed to the key (the internal token is unrestricted and
// unresolvable to a key record).
export async function POST(request) {
  const throttle = checkDashboardThrottle(request, "basic-chat/completions", DASHBOARD_THROTTLE_MAX_TEST);
  if (!throttle.allowed) {
    return NextResponse.json(
      { error: "Too many messages. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(throttle.retryAfterSec) } }
    );
  }
  try {
    const { keyId, model, messages } = await request.json().catch(() => ({}));
    if (!keyId || typeof keyId !== "string") {
      return NextResponse.json({ error: "keyId required" }, { status: 400 });
    }
    if (!model || typeof model !== "string" || !model.trim()) {
      return NextResponse.json({ error: "Model required" }, { status: 400 });
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json({ error: "messages required" }, { status: 400 });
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
    // Restricted keys keep their allow-list even on a chat call.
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
        stream: true,
        messages,
      }),
      // No fixed timeout: a streamed reply can legitimately run for
      // minutes. The client's own abort (Stop button / navigation)
      // propagates through request.signal and cancels the upstream call.
      signal: request.signal,
    });
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => "");
      let message = `HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(detail);
        message = parsed?.error?.message || parsed?.error || message;
      } catch {
        if (detail) message = detail;
      }
      return NextResponse.json(
        { error: typeof message === "string" ? message : JSON.stringify(message) },
        { status: res.status || 502 }
      );
    }
    return new Response(res.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (err) {
    if (err?.name === "AbortError") {
      // Client disconnected mid-stream; nothing left to answer.
      return new Response(null, { status: 499 });
    }
    return NextResponse.json({ error: err?.message || "Chat failed" }, { status: 500 });
  }
}
