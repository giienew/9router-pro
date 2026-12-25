import assert from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const changelog = readFileSync(join(root, "CHANGELOG-PRO.md"), "utf8");
const readme = readFileSync(join(root, "README.md"), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const cliPkg = JSON.parse(readFileSync(join(root, "cli", "package.json"), "utf8"));

describe("changelog consistency (dashboard modal source)", () => {
  it("top entry matches the shipped package version", () => {
    const headings = [...changelog.matchAll(/^## v(\S+)$/gm)].map((m) => m[1]);
    assert.ok(headings.length > 0, "changelog has version headings");
    assert.equal(headings[0], pkg.version);
    assert.equal(cliPkg.version, pkg.version);
  });

  it("entries are newest-first with no missing recent releases", () => {
    const headings = [...changelog.matchAll(/^## v0\.5\.109-pro\.(\d+)$/gm)].map((m) =>
      Number(m[1]),
    );
    const sorted = [...headings].sort((a, b) => b - a);
    assert.deepEqual(headings, sorted);
    for (const n of [42, 41, 40, 39]) {
      assert.ok(headings.includes(n), `pro.${n} entry present`);
    }
  });

  it("README What's new matches the current version", () => {
    const proN = pkg.version.match(/-pro\.(\d+)$/)?.[1];
    assert.ok(readme.includes(`What's new in pro.${proN}`));
  });
});
