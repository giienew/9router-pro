// 9Router Pro: Available Models rows show the old indicator — active
// model = green check, failed test / disabled model = red cross — on
// phone too (the row icon must not be hidden on small screens).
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
const modelsCard = read("../../src/app/(dashboard)/dashboard/providers/components/ModelsCard.js");

describe("Available Models check/cross indicator", () => {
  it("active model shows green check, failed test shows red cross", () => {
    expect(row).toContain('const showCheck = testStatus !== "error"');
    expect(row).toContain('{showCheck ? "check_circle" : "cancel"}');
    expect(row).toContain('"#22c55e"');
    expect(row).toContain('"#ef4444"');
    expect(row).not.toContain("smart_toy");
  });

  it("never hides the row icon on phone", () => {
    expect(row).not.toContain("max-sm:hidden");
  });

  it("disabled models carry a cross", () => {
    expect(page).toContain('text-red-500/80" aria-hidden="true">cancel</span>');
  });

  it("compatible and media model rows use the same indicator", () => {
    for (const src of [compatible, modelsCard]) {
      expect(src).toContain('{testStatus === "error" ? "cancel" : "check_circle"}');
      expect(src).not.toContain("smart_toy");
    }
  });
});
