import { describe, expect, it } from "vitest";
import { parseJsonObject } from "@/lib/db/helpers/jsonCol.js";
import { mergeWithDefaults } from "@/lib/db/repos/settingsRepo.js";
import { toProviderConnectionResponse } from "@/lib/providerConnectionResponse.js";

// A pro.34-era DB can carry rows whose `data` blob is malformed JSON or
// valid JSON of the wrong shape ("null", "\"str\"", "123", "[...]").
// One such row used to 500 GET /api/providers?summary=1 (stats fallback
// read .testStatus off null) and every GET /api/proxy-pools variant
// (rowToPool read .proxyUrl off null).
describe("parseJsonObject", () => {
  it("returns plain objects unchanged", () => {
    expect(parseJsonObject('{"a":1}')).toEqual({ a: 1 });
  });
  it.each(["null", '"str"', "123", "true", "[1,2]", "{broken", "", null, undefined])(
    "normalizes %j to {}",
    (input) => expect(parseJsonObject(input)).toEqual({}),
  );
});

describe("mergeWithDefaults with legacy wrong-typed settings", () => {
  it("falls back to defaults for wrong-typed known keys, keeps unknown keys", () => {
    const merged = mergeWithDefaults({
      providerStrategies: "oops",
      comboStrategies: [1, 2],
      capacityAdapter: null,
      requireLogin: "false",
      outboundProxyUrl: 123,
      stickyRoundRobinLimit: "3",
      customLegacyKey: { keep: true },
    });
    expect(merged.providerStrategies).toEqual({});
    expect(merged.comboStrategies).toEqual({});
    expect(merged.capacityAdapter.vision.enabled).toBe(true);
    expect(merged.requireLogin).toBe(true);
    expect(merged.outboundProxyUrl).toBe("");
    expect(merged.stickyRoundRobinLimit).toBe(3);
    expect(merged.customLegacyKey).toEqual({ keep: true });
  });
  it("tolerates a non-object settings blob", () => {
    expect(mergeWithDefaults(null).requireLogin).toBe(true);
    expect(mergeWithDefaults("str").requireLogin).toBe(true);
  });
  it("keeps correctly-typed stored values", () => {
    const merged = mergeWithDefaults({ requireLogin: false, providerStrategies: { openai: "x" } });
    expect(merged.requireLogin).toBe(false);
    expect(merged.providerStrategies).toEqual({ openai: "x" });
  });
});

describe("toProviderConnectionResponse with corrupt providerSpecificData", () => {
  it.each(["oops-string", 42, ["a"]])("normalizes %j to {}", (psd) => {
    const out = toProviderConnectionResponse({ id: "c1", apiKey: "sk", providerSpecificData: psd });
    expect(out.providerSpecificData).toEqual({});
    expect(out.apiKey).toBeUndefined();
  });
});
