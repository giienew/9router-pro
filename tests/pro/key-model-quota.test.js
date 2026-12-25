import assert from "node:assert";
import { cleanKeyModelQuotas, matchModelQuotaPattern, checkModelRpm } from "../../src/lib/db/repos/keyModelQuotaRepo.js";
import { __resetKeyRateLimiter, getModelRpmUsed, modelRpmBucket } from "../../src/lib/keyRateLimiter.js";

describe("key model quotas", () => {
  it("cleans, dedupes, defaults window", () => {
    assert.deepEqual(cleanKeyModelQuotas([
      { model: "gemini", limit: 1000000 },
      { model: "GEMINI", limit: 5 },
      { model: "savant", limit: "500000", windowHours: 168 },
      { model: "", limit: 10 },
      { model: "bad", limit: 0 },
    ]), [
      { model: "gemini", limit: 1000000, windowHours: 24, enabled: true },
      { model: "savant", limit: 500000, windowHours: 168, enabled: true },
    ]);
    assert.equal(cleanKeyModelQuotas([]), null);
    assert.equal(cleanKeyModelQuotas(null), null);
  });
  it("bare word substring, provider/model exact, glob", () => {
    assert.equal(matchModelQuotaPattern("gemini", "google", "gemini-3-pro"), true);
    assert.equal(matchModelQuotaPattern("savant", "kryzen", "subq-savant-1.4-uncensored"), true);
    assert.equal(matchModelQuotaPattern("savant", "kryzen", "gemini-3-pro"), false);
    assert.equal(matchModelQuotaPattern("kryzen/subq-savant-1.4-uncensored", "kryzen", "subq-savant-1.4-uncensored"), true);
    assert.equal(matchModelQuotaPattern("kryzen/other", "kryzen", "subq-savant-1.4-uncensored"), false);
    assert.equal(matchModelQuotaPattern("*/gemini-*", "google", "gemini-3-pro"), true);
    // Auto-detect picker stores alias/model; exact match via requested model.
    assert.equal(matchModelQuotaPattern("kryzen/sb/subq-savant-1.5", "kryzen", "sb/subq-savant-1.5", "kryzen/sb/subq-savant-1.5"), true);
  });
  it("rpm: token, rpm, or both; neither is dropped; rpm capped", () => {
    assert.deepEqual(cleanKeyModelQuotas([
      { model: "gemini", limit: 1000000, rpm: 10 },
      { model: "savant", rpm: "5" },
      { model: "claude", limit: 500000 },
      { model: "bad", limit: 0, rpm: 0 },
      { model: "huge", rpm: 99999999 },
    ]), [
      { model: "gemini", limit: 1000000, rpm: 10, windowHours: 24, enabled: true },
      { model: "savant", rpm: 5, windowHours: 24, enabled: true },
      { model: "claude", limit: 500000, windowHours: 24, enabled: true },
      { model: "huge", rpm: 1000000, windowHours: 24, enabled: true },
    ]);
  });
});

describe("per-model rpm", () => {
  const quotas = [
    { model: "gemini", rpm: 2 },
    { model: "savant", limit: 500000 },
  ];
  it("limit hit blocks, other model and other key unaffected, unset rpm unlimited", () => {
    __resetKeyRateLimiter();
    const t0 = 1_700_000_000_000;
    assert.equal(checkModelRpm("k1", quotas, "google", "gemini-3-pro", null, t0).blocked, false);
    assert.equal(checkModelRpm("k1", quotas, "google", "gemini-3-pro", null, t0 + 1000).blocked, false);
    const over = checkModelRpm("k1", quotas, "google", "gemini-3-pro", null, t0 + 2000);
    assert.equal(over.blocked, true);
    assert.equal(over.kind, "rpm");
    assert.equal(over.used, 2);
    assert.equal(over.limit, 2);
    assert.ok(over.retryAfterSec > 0 && over.retryAfterSec <= 60);
    // Token-only row: no rpm cap. Unmatched model: no cap. Other key: own budget.
    for (let i = 0; i < 5; i++) {
      assert.equal(checkModelRpm("k1", quotas, "kryzen", "subq-savant-1.4", null, t0 + 2000).blocked, false);
      assert.equal(checkModelRpm("k1", quotas, "anthropic", "claude-sonnet", null, t0 + 2000).blocked, false);
    }
    assert.equal(checkModelRpm("k2", quotas, "google", "gemini-3-pro", null, t0 + 2000).blocked, false);
    // Window slides: a minute after the first request, admission resumes.
    assert.equal(checkModelRpm("k1", quotas, "google", "gemini-3-pro", null, t0 + 61000).blocked, false);
  });
  it("a blocked overlapping pattern does not consume the other pattern", () => {
    __resetKeyRateLimiter();
    const t0 = 1_700_000_000_000;
    const rows = [{ model: "gemini", rpm: 1 }, { model: "*/gemini-*", rpm: 10 }];
    assert.equal(checkModelRpm("k1", rows, "google", "gemini-3-pro", null, t0).blocked, false);
    assert.equal(checkModelRpm("k1", rows, "google", "gemini-3-pro", null, t0 + 1000).blocked, true);
    assert.equal(getModelRpmUsed(modelRpmBucket("k1", "*/gemini-*"), t0 + 1000), 1);
  });
});
