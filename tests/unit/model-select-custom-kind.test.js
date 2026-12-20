import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { modelMatchesKind } from "@/shared/utils/providerCustomModels.js";

// Regression: user-added Nace Drex models (nace/drex-max-v2,
// nace/drex-latest, stored type "systemone") showed on the provider page
// but not in the combo "Select System One Router Model" picker, which
// only listed the two registry models. The picker rows built from
// /api/models/custom dropped the stored type, so the typed-kind filter
// removed every custom row.
describe("modelMatchesKind", () => {
  it("keeps registry rows of the requested kind", () => {
    expect(modelMatchesKind({ id: "drex-max", kind: "systemone" }, "systemone", ["systemone"])).toBe(true);
    expect(modelMatchesKind({ id: "gpt-5", kind: "llm" }, "systemone", ["llm", "systemone"])).toBe(false);
  });

  it("keeps custom rows carrying their stored type", () => {
    const custom = { id: "drex-max-v2", kind: "systemone", isCustom: true };
    expect(modelMatchesKind(custom, "systemone", ["systemone"])).toBe(true);
    expect(modelMatchesKind({ id: "x", type: "image", isCustom: true }, "image", ["llm", "image"])).toBe(true);
    expect(modelMatchesKind({ id: "x", type: "llm", isCustom: true }, "image", ["llm", "image"])).toBe(false);
  });

  it("infers the kind for llm-typed custom rows on single-kind providers", () => {
    const legacy = { id: "drex-latest", kind: "llm", isCustom: true };
    expect(modelMatchesKind(legacy, "systemone", ["systemone"])).toBe(true);
    expect(modelMatchesKind({ id: "drex-latest", isCustom: true }, "systemone", ["systemone"])).toBe(true);
  });

  it("does not infer on multi-kind providers or for registry rows", () => {
    expect(modelMatchesKind({ id: "x", kind: "llm", isCustom: true }, "image", ["llm", "image"])).toBe(false);
    expect(modelMatchesKind({ id: "x", kind: "llm" }, "systemone", ["systemone"])).toBe(false);
    expect(modelMatchesKind({ id: "x", kind: "tts", isCustom: true }, "image", ["image"])).toBe(false);
  });

  it("passes everything without a kind filter and keeps placeholders", () => {
    expect(modelMatchesKind({ id: "x" }, null, ["llm"])).toBe(true);
    expect(modelMatchesKind({ id: "x", isPlaceholder: true }, "image", ["image"])).toBe(true);
  });
});

describe("ModelSelectModal custom-row kind wiring", () => {
  const src = fs.readFileSync(
    new URL("../../src/shared/components/ModelSelectModal.js", import.meta.url),
    "utf-8"
  );

  it("filters typed pickers through modelMatchesKind with provider serviceKinds", () => {
    expect(src).toContain("modelMatchesKind(m, kindFilter, providerInfo?.serviceKinds)");
    expect(src).toContain("modelMatchesKind(m, kindFilter, providerInfo.serviceKinds)");
  });

  it("carries the stored kind on custom rows in every provider branch", () => {
    // passthrough, compatible-node, alias and registered-custom rows
    const occurrences = src.match(/kind: getModelKind\((m|registered)\)/g) || [];
    expect(occurrences.length).toBeGreaterThanOrEqual(5);
    expect(src).toContain("value: `${alias}/${m.id}`, kind: getModelKind(m), isCustom: true");
  });
});
