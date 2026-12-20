#!/usr/bin/env node
// Publish gate: root, cli, standalone bundle, and cli/app must all carry the
// same version. Born from pro.35, published without a rebuild after the bump:
// CLI said pro.35, dashboard (version inlined at build time) said pro.34 and
// the update banner never cleared. Fail the publish instead of shipping that.
const fs = require("fs");
const path = require("path");

const cliDir = path.resolve(__dirname, "..");
const appDir = path.resolve(cliDir, "..");

function readVersion(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).version || null;
  } catch {
    return null;
  }
}

function findStandalonePkg() {
  const candidates = [
    path.join(appDir, ".next-cli-build", "standalone", "package.json"),
    path.join(appDir, ".next", "standalone", "package.json"),
  ];
  // Next may nest standalone under the project folder name.
  for (const base of [".next-cli-build", ".next"]) {
    const dir = path.join(appDir, base, "standalone");
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) candidates.push(path.join(dir, entry.name, "package.json"));
      }
    } catch {}
  }
  return candidates.find((file) => fs.existsSync(file)) || null;
}

function findJunk(dir, hits = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return hits;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === ".build-home" || entry.name === ".9router") hits.push(full);
      else if (entry.name === "tests" && dir === path.join(cliDir, "app")) hits.push(full);
      else if (entry.name !== "node_modules") findJunk(full, hits);
    } else if (entry.name.endsWith(".tgz") || ["jwt-secret","machine-id","machine-id-salt","credential-key","api-key-secret"].includes(entry.name)) {
      hits.push(full);
    }
  }
  return hits;
}

const rootVersion = readVersion(path.join(appDir, "package.json"));
const cliVersion = readVersion(path.join(cliDir, "package.json"));
const standalonePkg = findStandalonePkg();
const standaloneVersion = standalonePkg ? readVersion(standalonePkg) : null;
// Every standalone package.json (incl. sibling folders tracing may have pulled
// in from a shared workspace root) must agree — a foreign tree in the bundle
// means the tarball is contaminated, however clean the main label looks.
const allStandalonePkgs = [];
for (const base of [".next-cli-build", ".next"]) {
  const dir = path.join(appDir, base, "standalone");
  const walk = (d, depth) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory() && depth < 2 && e.name !== "node_modules") walk(path.join(d, e.name), depth + 1);
      else if (e.name === "package.json" && depth <= 1) allStandalonePkgs.push(path.join(d, e.name));
    }
  };
  walk(dir, 0);
}
const cliAppPkg = path.join(cliDir, "app", "package.json");
const cliAppVersion = readVersion(cliAppPkg);

const rows = [
  ["root package.json", rootVersion],
  ["cli/package.json", cliVersion],
  [`standalone (${standalonePkg ? path.relative(appDir, standalonePkg) : "missing"})`, standaloneVersion],
  ["cli/app/package.json", cliAppVersion],
];
for (const [label, version] of rows) console.log(`  ${label}: ${version ?? "MISSING"}`);

const problems = [];
if (!rootVersion || !cliVersion) problems.push("root/cli version unreadable");
if (!standaloneVersion) problems.push("standalone build missing — rebuild before publish (npm run build)");
if (!cliAppVersion) problems.push("cli/app missing — run the cli build before publish (npm --prefix cli run build)");
const versions = new Set(rows.map(([, v]) => v).filter(Boolean));
if (versions.size > 1) {
  problems.push(
    `version mismatch (${[...versions].join(" vs ")}) — bump first, then rebuild, then publish`,
  );
}

for (const pkg of allStandalonePkgs) {
  const v = readVersion(pkg);
  if (v && rootVersion && v !== rootVersion) {
    problems.push(`foreign standalone tree ${path.relative(appDir, pkg)} is ${v}, expected ${rootVersion} — tracing pulled in another checkout; rebuild from a clean tree with a real node_modules`);
  }
}
// Size guard: pro.35 tarball unpacked to ~88MB. A bundle several times that
// means tracing/copying swallowed whole node_modules (symlinked worktree).
function dirSize(dir) {
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    try {
      if (e.isDirectory()) total += dirSize(full);
      else if (e.isFile()) total += fs.statSync(full).size;
    } catch {}
  }
  return total;
}
const cliAppBytes = dirSize(path.join(cliDir, "app"));
console.log(`  cli/app size: ${(cliAppBytes / 1048576).toFixed(0)}MB`);
if (cliAppBytes > 250 * 1048576) {
  problems.push(`cli/app is ${(cliAppBytes / 1048576).toFixed(0)}MB unpacked (cap 250MB, pro.35 was ~88MB) — bundle is bloated, do not publish`);
}

const junk = findJunk(path.join(cliDir, "app"));
if (junk.length > 0) {
  problems.push(`junk inside cli/app would ship in the tarball:\n    ${junk.join("\n    ")}`);
}

if (problems.length > 0) {
  console.error(`\n❌ Publish gate FAILED:\n  - ${problems.join("\n  - ")}`);
  process.exit(1);
}
console.log(`✅ Publish gate passed: all versions = ${rootVersion}, no tarball junk`);
