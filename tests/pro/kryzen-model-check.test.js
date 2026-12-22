// 9Router Pro: Kryzen Team Free Available Models must show the green
// check (auto-detected = available) on phone too — the row icon must
// not be hidden on small screens again.
// Run: npx vitest run pro/kryzen-model-check.test.js (from tests/)
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const row = readFileSync(
  join(here, "../../src/app/(dashboard)/dashboard/providers/[id]/ModelRow.js"),
  "utf8"
);
const page = readFileSync(
  join(here, "../../src/app/(dashboard)/dashboard/providers/[id]/page.js"),
  "utf8"
);

describe("Kryzen model row green check", () => {
  it("shows check_circle for available (community auto-detected) models", () => {
    expect(row).toContain("isAvailable");
    expect(row).toContain('showCheck ? "check_circle"');
    expect(row).toContain('"#22c55e"');
    // A failed test still wins over the available check.
    expect(row).toContain('isAvailable && testStatus !== "error"');
  });

  it("never hides the row icon on phone", () => {
    expect(row).not.toContain("max-sm:hidden");
  });

  it("provider page marks community models available", () => {
    const marks = page.match(/isAvailable=\{!!providerInfo\.community\}/g) || [];
    expect(marks.length).toBe(2);
  });
});
