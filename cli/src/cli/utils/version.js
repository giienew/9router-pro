// Version compare for Pro releases: "0.5.109-pro.41" > "0.5.109-pro.40".
// The old split(".").map(Number) turned "109-pro" into NaN, so every
// patch/pro bump compared equal and the CLI update check never fired.
function parseVersion(v) {
  const m = String(v || "").trim().replace(/^v/, "").match(/^(\d+)\.(\d+)\.(\d+)(?:-pro\.(\d+))?/);
  if (!m) return null;
  return { base: [Number(m[1]), Number(m[2]), Number(m[3])], pro: m[4] ? Number(m[4]) : 0 };
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa.base[i] !== pb.base[i]) return pa.base[i] > pb.base[i] ? 1 : -1;
  }
  if (pa.pro !== pb.pro) return pa.pro > pb.pro ? 1 : -1;
  return 0;
}

module.exports = { parseVersion, compareVersions };
