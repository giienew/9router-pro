// Combo all-fail Retry-After: the envelope must carry the earliest member
// retry hint — from the member's `retry-after` header first (that is what
// unavailableResponse / upstream 429s send; the body rarely has retryAfter)
// — and an invalid date must never surface as `retry-after: NaN`.
import { describe, expect, it, vi } from "vitest";
import { handleComboChat, parseMemberRetryAfter } from "../../open-sse/services/combo.js";

const silentLog = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

function fail429(headers = {}, body = { error: { message: "rate limited" } }) {
  return new Response(JSON.stringify(body), {
    status: 429,
    headers: { "content-type": "application/json", ...headers },
  });
}

async function allFail(members) {
  const handleSingleModel = vi.fn(async (_body, modelStr) => members[modelStr]());
  return handleComboChat({
    body: { messages: [{ role: "user", content: "hi" }] },
    models: Object.keys(members),
    handleSingleModel,
    log: silentLog,
    comboStrategy: "fallback",
  });
}

describe("parseMemberRetryAfter", () => {
  const now = Date.parse("2026-12-20T00:00:00Z");
  const res = (h) => ({ headers: { get: (k) => h[k] ?? null } });

  it("reads delta-seconds from the header", () => {
    expect(parseMemberRetryAfter(res({ "retry-after": "120" }), null, now))
      .toBe(new Date(now + 120000).toISOString());
  });

  it("reads an HTTP-date from the header", () => {
    const at = new Date(now + 90000).toUTCString();
    expect(parseMemberRetryAfter(res({ "retry-after": at }), null, now))
      .toBe(new Date(now + 90000).toISOString());
  });

  it("falls back to a valid body retryAfter when the header is invalid", () => {
    const iso = new Date(now + 60000).toISOString();
    expect(parseMemberRetryAfter(res({ "retry-after": "not-a-date" }), { retryAfter: iso }, now)).toBe(iso);
  });

  it("drops invalid, past, and zero values instead of producing NaN", () => {
    expect(parseMemberRetryAfter(res({ "retry-after": "garbage" }), { retryAfter: "also-garbage" }, now)).toBeNull();
    expect(parseMemberRetryAfter(res({ "retry-after": new Date(now - 1000).toUTCString() }), null, now)).toBeNull();
    expect(parseMemberRetryAfter(res({ "retry-after": "0" }), null, now)).toBeNull();
    expect(parseMemberRetryAfter(res({}), null, now)).toBeNull();
  });

  it("caps absurd deltas instead of overflowing Date", () => {
    const out = parseMemberRetryAfter(res({ "retry-after": "999999999999" }), null, now);
    expect(Number.isFinite(Date.parse(out))).toBe(true);
    expect(Date.parse(out) - now).toBeLessThanOrEqual(30 * 24 * 3600 * 1000);
  });
});

describe("combo all-fail Retry-After envelope", () => {
  it("carries the earliest member header hint", async () => {
    const result = await allFail({
      "provider-a/model-a": () => fail429({ "retry-after": "120" }),
      "provider-b/model-b": () => fail429({ "retry-after": "30" }),
    });
    expect(result.status).toBe(429);
    const header = Number(result.headers.get("retry-after"));
    expect(header).toBeGreaterThan(0);
    expect(header).toBeLessThanOrEqual(30);
    const body = await result.json();
    expect(body.error.message).toContain("reset after");
    expect(body.error.message).not.toContain("NaN");
  });

  it("invalid member dates produce no NaN header or message", async () => {
    const result = await allFail({
      "provider-a/model-a": () => fail429({ "retry-after": "not-a-date" }, { error: { message: "rate limited" }, retryAfter: "garbage" }),
      "provider-b/model-b": () => fail429({ "retry-after": "also-not-a-date" }),
    });
    expect(result.status).toBe(429);
    expect(result.headers.get("retry-after")).toBeNull();
    const body = await result.json();
    expect(body.error.message).not.toContain("NaN");
  });
});
