import assert from "node:assert";
import { cleanKeyModelQuotas, matchModelQuotaPattern } from "../../src/lib/db/repos/keyModelQuotaRepo.js";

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
  });
});
