import { describe, it, expect } from "vitest";
import { getPricingForModel, MODEL_PRICING, PATTERN_PRICING } from "../../open-sse/providers/pricing.js";

describe("gemini-4-hydrogen-sonar pricing (audit F-5)", () => {
  it("is priced via the gemini-4-hydrogen* pattern (1.50/7.50, ori v0.6.3)", () => {
    // Hydrogen is flat $1.50/$7.50 across the 1M window; implicit caching
    // only (95% off input), cache_creation bills as plain input.
    expect(getPricingForModel("antigravity", "gemini-4-hydrogen-sonar")).toEqual({
      input: 1.50,
      output: 7.50,
      cached: 0.075,
      reasoning: 7.50,
      cache_creation: 1.50,
    });
  });

  it("cache_creation follows the Gemini $2-input precedent (1x input, not 0.1875)", () => {
    // Every other $2.00-input Gemini row charges cache_creation at 1x input
    // (gemini-3-pro-preview, gemini-2.5-pro, gemini-3.1-pro-low). The pattern
    // shipped with 0.1875 — 0.09x input, a decimal slip from the 3.8 row's
    // 1.875 — which undercharged cache-creation tokens 10x.
    expect(MODEL_PRICING["gemini-3-pro-preview"].cache_creation).toBe(2.00);
    expect(MODEL_PRICING["gemini-2.5-pro"].cache_creation).toBe(2.00);
    const pattern = PATTERN_PRICING.find((p) => p.pattern === "gemini-4-*");
    expect(pattern).toBeDefined();
    expect(pattern.pricing.cache_creation).toBe(2.00);
  });
});
