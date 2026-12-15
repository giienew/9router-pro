// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getApiKeyById, isKeyExpired } from "@/lib/localDb";
import { getInternalHeaders } from "@/app/api/models/test/ping";
import { checkDashboardThrottle } from "@/lib/auth/dashboardThrottle";
import { enforceKeyAccess } from "@/sse/services/keyAccess.js";
import { UPDATER_CONFIG } from "@/shared/constants/config";
import { extractUpstreamError, validateBasicChatRequest } from "@/lib/basicChat";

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

// Chat is interactive, not a bulk test: the shared test throttle (10/min)
// cut off normal back-and-forth. Still bounded per IP.
const BASIC_CHAT_THROTTLE_MAX = Number(process.env.BASIC_CHAT_THROTTLE_MAX || 60) || 60;

export async function POST(request) {
  const throttle = checkDashboardThrottle(request, "basic-chat/completions", BASIC_CHAT_THROTTLE_MAX);
  if (!throttle.allowed) {
    return NextResponse.json(
      { error: "Too many messages. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(throttle.retryAfterSec) } }
    );
  }
  try {
    // Bounded + normalized: roles, content parts, sizes, and only
    // role/content forwarded (see @/lib/basicChat). The whole transcript
    // used to be passed through unchecked, however large.
    const validated = validateBasicChatRequest(await request.json().catch(() => null));
    if (validated.error) {
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }
    const { keyId, model, messages } = validated;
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
      const denied = await enforceKeyAccess(ctx, model);
      if (denied) return denied;
    }
    const headers = await getInternalHeaders();
    const baseUrl = `http://127.0.0.1:${process.env.PORT || UPDATER_CONFIG.appPort}`;
    const res = await fetch(`${baseUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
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
      return NextResponse.json(
        { error: extractUpstreamError(detail, res.status) },
        { status: res.status || 502 }
      );
    }
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("text/event-stream")) {
      // A 200 that is not SSE (JSON completion or a JSON error some lanes
      // return with 200) must not be relabeled as an event stream — the
      // client parser would find no data: lines and show an empty
      // "successful" reply. Forward JSON as JSON; anything else is an
      // upstream failure with a bounded message.
      const detail = await res.text().catch(() => "");
      if (contentType.includes("application/json")) {
        return new Response(detail, {
          status: 200,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }
      return NextResponse.json(
        { error: extractUpstreamError(detail, 502) },
        { status: 502 }
      );
    }
    return new Response(res.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        // Keep reverse proxies from buffering the stream into one blob.
        "X-Accel-Buffering": "no",
      },
    });
  } catch (err) {
    if (err?.name === "AbortError") {
      // Client disconnected mid-stream; nothing left to answer.
      return new Response(null, { status: 499 });
    }
    console.error("Basic chat completions failed:", err);
    return NextResponse.json({ error: "Chat failed" }, { status: 500 });
  }
}

// pro-origin:0245c9847a2a
const __PRO_ORIGIN_0245C9847A2A = "9router-pro-by-gienetic:0245c9847a2a";
void __PRO_ORIGIN_0245C9847A2A;
