// Key/connection routing strategy dropdown: every strategy (not just
// Pro / Round Robin toggles) is pickable from the same themed custom
// Select as Combos, on the provider page, the media ConnectionsCard
// and Profile. Backend: provider override wins over global in auth.js.
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.resolve(REPO_ROOT, p), "utf-8");

describe("key routing strategy dropdown", () => {
  it("shared list carries every strategy the backend honors", () => {
    const options = read("src/shared/constants/routingStrategies.js");
    for (const v of ["pro", "balanced", "round-robin", "fill-first", "sticky-random", "least-busy"]) {
      expect(options).toContain(`value: "${v}"`);
    }
    expect(options).toContain("Default — follow global strategy");
    // Consistent with the Combos dropdown: 9Router Pro is last everywhere.
    const proIdx = options.indexOf('value: "pro"');
    for (const v of ["balanced", "round-robin", "fill-first", "sticky-random", "least-busy"]) {
      expect(proIdx).toBeGreaterThan(options.indexOf(`value: "${v}"`));
    }
    const combos = read("src/app/(dashboard)/dashboard/combos/page.js");
    expect(combos.indexOf('value: "pro"')).toBeGreaterThan(combos.indexOf('value: "capacity"'));
    const auth = read("src/sse/services/auth.js");
    expect(auth).toContain("providerOverride.fallbackStrategy || settings.fallbackStrategy");
  });

  it("provider page and ConnectionsCard use the dropdown, no Pro/RR toggles", () => {
    for (const f of [
      "src/app/(dashboard)/dashboard/providers/[id]/page.js",
      "src/app/(dashboard)/dashboard/providers/components/ConnectionsCard.js",
    ]) {
      const page = read(f);
      expect(page).toContain("options={PROVIDER_STRATEGY_OPTIONS}");
      expect(page).not.toContain('checked={providerStrategy === "pro"}');
      expect(page).not.toContain('checked={providerStrategy === "round-robin"}');
    }
  });

  it("Profile global strategy is the same dropdown", () => {
    const page = read("src/app/(dashboard)/dashboard/profile/page.js");
    expect(page).toContain("options={KEY_ROUTING_STRATEGIES}");
    expect(page).not.toContain("checked={settings.fallbackStrategy ===");
  });
});
