// 9Router Pro: Available Models row indicator reflects the model test
// only — neutral (no check) before any test, green check after a
// successful test, red cross after a failed one, grey cross for
// disabled models. Same on every provider incl. Kryzen, phone too
// (the row icon must not be hidden on small screens).
// Run: npx vitest run pro/kryzen-model-check.test.js (from tests/)
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, rel), "utf8");
const row = read("../../src/app/(dashboard)/dashboard/providers/[id]/ModelRow.js");
const page = read("../../src/app/(dashboard)/dashboard/providers/[id]/page.js");
const compatible = read("../../src/app/(dashboard)/dashboard/providers/[id]/CompatibleModelsSection.js");
const passthrough = read("../../src/app/(dashboard)/dashboard/providers/[id]/PassthroughModelsSection.js");
const modelsCard = read("../../src/app/(dashboard)/dashboard/providers/components/ModelsCard.js");

const NEUTRAL = '{testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy"}';

describe("Available Models test-state indicator", () => {
  it("check only after a successful test, cross after a failed one, neutral before", () => {
    for (const src of [row, compatible, passthrough, modelsCard]) {
      expect(src).toContain(NEUTRAL);
      // No default-active check: check_circle is gated on testStatus ok.
      expect(src).not.toContain('testStatus !== "error"');
      expect(src).not.toContain('{testStatus === "error" ? "cancel" : "check_circle"}');
      expect(src).toContain('"#22c55e"');
      expect(src).toContain('"#ef4444"');
      expect(src).toContain('"border-border"');
    }
  });

  it("never hides the row icon on phone", () => {
    expect(row).not.toContain("max-sm:hidden");
  });

  it("disabled models carry a grey cross", () => {
    expect(page).toContain('text-text-muted" aria-hidden="true">cancel</span>');
  });
});
