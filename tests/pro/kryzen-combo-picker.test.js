import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { mergeDetectedPickerModels } from "@/shared/utils/providerCustomModels.js";
import kryzenTeam from "open-sse/providers/registry/kryzen-team.js";

const DETECTED = [
  { id: "subq-savant-1.4-uncensored", name: "SubQ Savant 1.4 Uncensored" },
  { id: "subq-savant-1.5-uncensored", name: "subq-savant-1.5-uncensored" },
  { id: "sb/subq-savant-1.4", name: "sb/subq-savant-1.4" },
  { id: "sb/subq-savant-1.5", name: "sb/subq-savant-1.5" },
];

describe("combo picker auto-detected models (Kryzen 4 available, 1 shown)", () => {
  it("merges detected models into picker rows without duplicates", () => {
    const combined = [{ id: "subq-savant-1.4-uncensored", name: "SubQ Savant 1.4 Uncensored", value: "kryzen/subq-savant-1.4-uncensored" }];
    const merged = mergeDetectedPickerModels(combined, DETECTED, "kryzen");
    expect(merged.map((m) => m.value)).toEqual([
      "kryzen/subq-savant-1.4-uncensored",
      "kryzen/subq-savant-1.5-uncensored",
      "kryzen/sb/subq-savant-1.4",
      "kryzen/sb/subq-savant-1.5",
    ]);
  });

  it("registry seeds cover the full known Kryzen catalogue", () => {
    expect(kryzenTeam.models.map((m) => m.id).sort()).toEqual(DETECTED.map((m) => m.id).sort());
  });

  it("picker fetches the same auto-detect catalogue as Available Models", () => {
    const src = fs.readFileSync(new URL("../../src/shared/components/ModelSelectModal.js", import.meta.url), "utf-8");
    expect(src).toContain("community-models");
    expect(src).toContain("mergeDetectedPickerModels");
    expect(src).toContain("fetchSuggestedModels");
  });
});
