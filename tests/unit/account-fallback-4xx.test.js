// Regression: an unmatched 4xx (a request-scoped failure) used to hit the
// transient-cooldown default, which locked the account for 30s and — with a
// single connection — answered every other request in that window with a copy of
// the first error. A 400 "maximum context length" from one session therefore
// looked like the same failure in unrelated sessions.
import { describe, expect, it } from "vitest";
import { checkFallbackError } from "../../open-sse/services/accountFallback.js";

describe("checkFallbackError — request-scoped vs account-scoped failures", () => {
  it("does not cool the account down for a 400 caused by the request", () => {
    const result = checkFallbackError(400, JSON.stringify({
      error: {
        message: "This model's maximum context length is 1048576 tokens. However, you requested 1186139 tokens",
        type: "invalid_request_error",
      },
    }));

    expect(result).toEqual({ shouldFallback: false, cooldownMs: 0, requestScoped: true });
  });

  it("still falls back for account-scoped statuses", () => {
    for (const status of [401, 402, 403, 404, 429]) {
      expect(checkFallbackError(status, "nope").shouldFallback).toBe(true);
    }
  });

  // P1-16 (A-m4): request-scoped 4xx short-circuit BEFORE generic text
  // rules. A 400 validation error whose body merely mentions "rate
  // limit" used to earn the account a backoff lock, while a plain 400
  // was correctly request-scoped. The status now dominates for 4xx
  // without their own rule; 402 keeps the payment rule for broke
  // accounts, and 429 keeps the rate-limit rule.
  it("no longer cools the account for rate-limit / quota wording on a request-scoped 4xx", () => {
    expect(checkFallbackError(400, "rate limit reached")).toEqual({
      shouldFallback: false, cooldownMs: 0, requestScoped: true,
    });
    expect(checkFallbackError(422, "quota exceeded")).toEqual({
      shouldFallback: false, cooldownMs: 0, requestScoped: true,
    });
  });

  it.each([
    "You have insufficient credits to make this request. Please purchase more credits to continue using the service.",
    "INSUFFICIENT CREDITS",
    "Insufficient credit balance",
    "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
    "CREDIT BALANCE IS TOO LOW",
  ])("credit wording on a 400 is request-scoped now (402 keeps the payment rule): %s", (message) => {
    expect(checkFallbackError(400, message)).toEqual({
      shouldFallback: false, cooldownMs: 0, requestScoped: true,
    });
  });

  it("parks a 402 credit error for the billing day, not 2s backoff", () => {
    // Credit exhaustion does not refill in seconds; the generic text rule
    // used to win over the 402 status rule and hand back rate-limit
    // backoff, so the router kept re-picking a broke account.
    expect(checkFallbackError(402, "insufficient credits")).toEqual({
      shouldFallback: true, cooldownMs: 24 * 60 * 60 * 1000, modelScoped: false,
    });
    expect(checkFallbackError(402, "Your credit balance is too low to access the API")).toEqual({
      shouldFallback: true, cooldownMs: 24 * 60 * 60 * 1000, modelScoped: false,
    });
    // Same wording on a 429 is a throttle, not billing.
    expect(checkFallbackError(429, "insufficient credit")).toEqual({
      shouldFallback: true, cooldownMs: 2000, newBackoffLevel: 1,
    });
  });

  it("groq 413 rate_limit_exceeded earns backoff despite the 4xx short-circuit", () => {
    // Groq TPM quota arrives as 413; 413 has no status rule, so generic
    // text rules were dead behind the request-scoped short-circuit.
    const body = JSON.stringify({ error: { code: "rate_limit_exceeded", message: "Request too large for model: tokens per minute (TPM) limit" } });
    expect(checkFallbackError(413, body, 0, "groq")).toEqual({
      shouldFallback: true, cooldownMs: 2000, newBackoffLevel: 1,
    });
    expect(checkFallbackError(413, "tokens per minute exceeded", 0, "groq").shouldFallback).toBe(true);
    // Another provider's 413 stays request-scoped.
    expect(checkFallbackError(413, body, 0, "dahl")).toEqual({
      shouldFallback: false, cooldownMs: 0, requestScoped: true,
    });
  });

  it("holds a billing-exhausted (402) account out for a full day, not 2 minutes", () => {
    // Mistral billing_no_api_budget_configured / Tokenharbor paid-model 402:
    // no credit wording, so the 402 status rule fires. Billing exhaustion
    // is account-wide and does not self-heal in minutes — a 2-minute lock
    // meant the router kept re-picking exhausted accounts.
    // modelScoped: false since 6cbc8d2e (non-backoff rules always carry it;
    // only the nvidia "degraded" rule sets it true).
    expect(checkFallbackError(402, "You need a subscription to access this API.")).toEqual({
      shouldFallback: true, cooldownMs: 24 * 60 * 60 * 1000, modelScoped: false,
    });
    expect(checkFallbackError(402, "Payment Required")).toEqual({
      shouldFallback: true, cooldownMs: 24 * 60 * 60 * 1000, modelScoped: false,
    });
  });

  it("provider-specific text rules still win over the short-circuit", () => {
    expect(checkFallbackError(400, "request illegal", 0, "codebuddy-intl")).toEqual({
      shouldFallback: true, cooldownMs: 2000, newBackoffLevel: 1,
    });
    // Same wording from another provider is not a provider rule.
    expect(checkFallbackError(400, "request illegal", 0, "dahl")).toEqual({
      shouldFallback: false, cooldownMs: 0, requestScoped: true,
    });
  });

  it("status-rule 4xx keep their rules even with rate-limit wording", () => {
    expect(checkFallbackError(404, "rate limit reached").shouldFallback).toBe(true);
    expect(checkFallbackError(429, "whatever").shouldFallback).toBe(true);
  });

  it("does not fall back for an ordinary bad request", () => {
    expect(checkFallbackError(400, "Bad request")).toEqual({
      shouldFallback: false, cooldownMs: 0, requestScoped: true,
    });
  });

  // Exhausted quota is not a throttle: the daily/free allowance does not
  // refill inside the <=5 min rate-limit backoff, so these bodies park the
  // account for a full hour instead of re-entering rotation every few
  // minutes to collect another certain 429 (Malibu quota_exhausted).
  it.each([
    "quota_exhausted",
    '{"error":{"code":"quota_exhausted","message":"quota exhausted"}}',
    "insufficient_credits",
    "No daily free token quota remaining",
    "Daily quota exceeded for this API key",
    // Priority: exhausted wording wins over generic backoff wording in the
    // same body ("rate limit" / "quota exceeded" substrings included).
    "rate limit: quota_exhausted",
    "rate limit exceeded — daily quota exceeded",
  ])("parks exhausted-quota wording for 1h, not rate-limit backoff: %s", (message) => {
    expect(checkFallbackError(429, message)).toEqual({
      shouldFallback: true, cooldownMs: 3600000, modelScoped: false,
    });
    // Park does not escalate with backoff level.
    expect(checkFallbackError(429, message, 9).cooldownMs).toBe(3600000);
  });

  it("plain throttle wording still gets exponential backoff, not the park", () => {
    expect(checkFallbackError(429, "rate limit reached")).toEqual({
      shouldFallback: true, cooldownMs: 2000, newBackoffLevel: 1,
    });
    expect(checkFallbackError(429, "quota exceeded")).toEqual({
      shouldFallback: true, cooldownMs: 2000, newBackoffLevel: 1,
    });
    expect(checkFallbackError(429, "insufficient credit")).toEqual({
      shouldFallback: true, cooldownMs: 2000, newBackoffLevel: 1,
    });
  });

  it("keeps the transient cooldown for unmatched server errors", () => {
    const result = checkFallbackError(503, "upstream exploded");

    expect(result.shouldFallback).toBe(true);
    expect(result.cooldownMs).toBeGreaterThan(0);
  });
});
