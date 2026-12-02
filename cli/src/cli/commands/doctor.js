/**
 * `9router doctor` — diagnose a Pro install without changing anything.
 * Read-only: checks Node, the server port, local config/runtime dirs and,
 * if the server is up, its /api/health endpoint. Exit 0 = no FAIL rows,
 * 1 = at least one FAIL row. Never prints a key or password.
 *
 * 9router-go parity checks (B8): besides the port, doctor resolves the
 * process that owns it (pid + socket owner), verifies the data dir is
 * writable, checks the SQLite DB file, and looks for a failed-bind marker
 * left by a previous start that could not bind. Every FAIL/WARN row names
 * the exact fix command for it.
 */

const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const HELP = `
Usage: 9router doctor [--port <n>] [--json]

Diagnose this machine's 9Router Pro setup. Read-only, no writes, no keys printed.
Checks: Node, package, data dir (+ writability), runtime dir, DB, env file,
port, socket owner, pid, pid files, failed-bind marker, server health.

  9router doctor               # defaults: port from PORT env or 3000
  9router doctor --port 20127  # check a different server port
  9router doctor --json        # machine-readable output

Failed-bind marker: <data-dir>/runtime/failed-bind.json — written by a
start that could not bind its port. Remove it once the owner is gone.
`;

const SQLITE_MAGIC = Buffer.from("SQLite format 3\0", "latin1");

// Data dir, mirroring src/lib/dataDir.js (the CLI cannot import that ESM
// module): DATA_DIR env wins, else ~/.9router (Windows: %APPDATA%/9router).
function resolveDataDir(env = process.env) {
  if (env.DATA_DIR && String(env.DATA_DIR).trim()) return String(env.DATA_DIR).trim();
  if (process.platform === "win32") {
    return path.join(env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "9router");
  }
  return path.join(os.homedir(), ".9router");
}

function fixForPort(port, platform = process.platform) {
  if (platform === "win32") {
    return `netstat -ano | findstr :${port}  — then taskkill /PID <pid> /F`;
  }
  return `fuser -k ${port}/tcp`;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM";
  }
}

function readPidFile(file) {
  try {
    const raw = fs.readFileSync(file, "utf8").trim();
    const pid = parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function readCmdline(pid, procRoot = "/proc") {
  try {
    const raw = fs.readFileSync(path.join(procRoot, String(pid), "cmdline"), "utf8");
    return raw.split("\0").filter(Boolean).join(" ") || null;
  } catch {
    return null;
  }
}

function readProcUid(pid, procRoot = "/proc") {
  try {
    const status = fs.readFileSync(path.join(procRoot, String(pid), "status"), "utf8");
    const line = status.split("\n").find((l) => l.startsWith("Uid:"));
    return line ? line.split(/\s+/)[1] : null;
  } catch {
    return null;
  }
}

// /proc/net/tcp{,6} rows for a listening socket on `port`.
// Returns [{ inode, state }] — inode is the socket id other /proc entries link to.
function parseProcNetTcp(text, port) {
  const want = port.toString(16).toUpperCase().padStart(4, "0");
  const out = [];
  try {
    for (const line of String(text || "").split("\n")) {
      const f = line.trim().split(/\s+/);
      if (f.length < 10 || !f[1] || !f[1].includes(":")) continue;
      const localPort = f[1].split(":")[1];
      if (!localPort || localPort.toUpperCase() !== want) continue;
      out.push({ inode: f[9], state: f[3] });
    }
  } catch { /* malformed table — no rows */ }
  return out;
}

// Who owns the listening socket on `port` (Linux /proc scan).
// Returns { pid, uid, cmdline, name } or null when it cannot be determined
// (not Linux, no /proc, or nobody is listening). Read-only.
function findSocketOwner(port, { procRoot = "/proc" } = {}) {
  try {
    if (process.platform !== "linux") return null;
    const inodes = new Set();
    for (const file of ["tcp", "tcp6"]) {
      const text = fs.readFileSync(path.join(procRoot, "net", file), "utf8");
      for (const row of parseProcNetTcp(text, port)) {
        if (row.state === "0A") inodes.add(row.inode);
      }
    }
    if (!inodes.size) return null;
    const pids = fs.readdirSync(procRoot).filter((n) => /^\d+$/.test(n));
    for (const pidStr of pids) {
      const fdDir = path.join(procRoot, pidStr, "fd");
      let fds;
      try { fds = fs.readdirSync(fdDir); } catch { continue; }
      for (const fd of fds) {
        let target;
        try { target = fs.readlinkSync(path.join(fdDir, fd)); } catch { continue; }
        const m = /^socket:\[(\d+)\]$/.exec(target);
        if (m && inodes.has(m[1])) {
          const pid = Number(pidStr);
          const cmdline = readCmdline(pid, procRoot);
          return {
            pid,
            uid: readProcUid(pid, procRoot),
            cmdline,
            name: cmdline ? cmdline.split(" ")[0] : null,
          };
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

// The SQLite DB file: exists, readable, SQLite magic, non-empty.
// Returns { status, detail, fix } — missing is a warn (created on first
// server start), a bad header is a fail (restore a backup, never edit it).
function checkDbFile(dbPath, backupsDir) {
  let stat;
  try {
    stat = fs.statSync(dbPath);
  } catch {
    return {
      status: "warn",
      detail: `missing — created on first server start (${dbPath})`,
      fix: "start the server once (9router setup, or npm start)",
    };
  }
  try {
    fs.accessSync(dbPath, fs.constants.R_OK);
  } catch {
    return {
      status: "fail",
      detail: `not readable (${dbPath})`,
      fix: `chmod u+r ${dbPath}`,
    };
  }
  if (stat.size === 0) {
    return {
      status: "fail",
      detail: `empty file (${dbPath})`,
      fix: `restore the newest backup from ${backupsDir}, or move the empty file aside and restart`,
    };
  }
  let head;
  try {
    const fd = fs.openSync(dbPath, "r");
    head = Buffer.alloc(SQLITE_MAGIC.length);
    fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
  } catch (err) {
    return { status: "fail", detail: `cannot read header: ${err.message}`, fix: `restore the newest backup from ${backupsDir}` };
  }
  if (!head.equals(SQLITE_MAGIC)) {
    return {
      status: "fail",
      detail: `not a SQLite database (bad header, ${(stat.size / 1024).toFixed(1)} KB)`,
      fix: `restore the newest backup from ${backupsDir}`,
    };
  }
  return {
    status: "ok",
    detail: `${dbPath} (${(stat.size / 1024).toFixed(1)} KB, SQLite header ok)`,
    fix: null,
  };
}

// Failed-bind marker left by a start that could not bind its port.
// { present:false } when absent; otherwise the recorded { port, pid, error, at }.
function readFailedBindMarker(markerPath) {
  try {
    if (!fs.existsSync(markerPath)) return { present: false };
    const raw = fs.readFileSync(markerPath, "utf8");
    try {
      const data = JSON.parse(raw);
      return { present: true, ...data, raw: null };
    } catch {
      return { present: true, raw: raw.trim().slice(0, 200) };
    }
  } catch (err) {
    return { present: false, error: err.message };
  }
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => { socket.destroy(); resolve(false); });
    socket.setTimeout(2000, () => { socket.destroy(); resolve(false); });
  });
}

async function health(port) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return { up: false, status: res.status };
    const json = await res.json().catch(() => ({}));
    return { up: true, status: res.status, version: json.version || json.appVersion || null };
  } catch {
    return { up: false, status: null };
  }
}

async function run(argv) {
  const opts = { port: Number(process.env.PORT) || 3000, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--port") {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v <= 0) throw new Error("Invalid --port value");
      opts.port = v;
    } else if (a === "--json") opts.json = true;
    else if (a === "-h" || a === "--help") { console.log(HELP); return 0; }
    else throw new Error(`Unknown option: ${a}`);
  }

  const rows = [];
  const check = (name, status, detail, fix = null) => rows.push({ name, status, detail, fix });

  const major = Number(process.version.slice(1).split(".")[0]);
  check("node", major >= 22 ? "ok" : "fail", `${process.version} (Pro needs Node >= 22)`,
    major >= 22 ? null : "install Node 22+ (https://nodejs.org)");
  const pkgPath = path.join(__dirname, "..", "..", "..", "package.json");
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    check("package", "ok", `${pkg.name}@${pkg.version}`);
  } catch (err) { check("package", "fail", `cannot read package.json: ${err.message}`); }

  const dataDir = resolveDataDir();
  const dataDirExists = fs.existsSync(dataDir);
  check("data-dir", dataDirExists ? "ok" : "warn", `${dataDir}${dataDirExists ? "" : " (missing — created on first server start)"}`,
    dataDirExists ? null : "start the server once (9router setup, or npm start)");
  if (dataDirExists) {
    try {
      fs.accessSync(dataDir, fs.constants.W_OK);
      check("data-dir-writable", "ok", `${dataDir} is writable`);
    } catch {
      check("data-dir-writable", "fail", `${dataDir} is not writable by this user`,
        `chmod u+w ${dataDir}  — or sudo chown -R $(whoami) ${dataDir}`);
    }
  } else {
    check("data-dir-writable", "warn", "skipped — data dir does not exist yet");
  }
  check("runtime-dir", fs.existsSync(path.join(dataDir, "runtime")) ? "ok" : "warn", "SQLite runtime (self-heals on server start)");

  // DB: ~/.9router/db/data.sqlite — header + readability, no sqlite driver needed.
  const dbPath = path.join(dataDir, "db", "data.sqlite");
  const db = checkDbFile(dbPath, path.join(dataDir, "db", "backups"));
  check("db", db.status, db.detail, db.fix);

  check("env-file", fs.existsSync(path.join(process.cwd(), ".env.local")) ? "ok" : "warn", ".env.local in current directory (PORT / INITIAL_PASSWORD live here after `9router setup`)");

  const inUse = await portInUse(opts.port);
  check("port", "info", `${opts.port} ${inUse ? "in use (a server may already be running)" : "free"}`);
  const h = await health(opts.port);

  // Socket owner + pid: who actually holds the port, if anyone.
  let owner = null;
  if (inUse) {
    owner = findSocketOwner(opts.port);
    if (owner) {
      const ours = h.up || (owner.cmdline || "").includes("9router") || (owner.cmdline || "").includes("next-server") || (owner.cmdline || "").includes("custom-server");
      check("socket-owner", ours ? "ok" : "warn",
        `port ${opts.port} held by pid ${owner.pid}${owner.uid !== null ? ` (uid ${owner.uid})` : ""}${owner.cmdline ? `: ${owner.cmdline.slice(0, 120)}` : ""}`,
        ours ? null : fixForPort(opts.port));
      check("pid", "ok", `server pid ${owner.pid}${owner.cmdline ? ` — ${owner.cmdline.slice(0, 120)}` : ""}`);
    } else {
      check("socket-owner", "warn", `port ${opts.port} is in use but the owner could not be determined (needs Linux /proc or lsof)`,
        fixForPort(opts.port));
      check("pid", "warn", "server pid unknown — owner could not be determined", fixForPort(opts.port));
    }
  } else {
    check("socket-owner", "ok", `port ${opts.port} is free — nothing to evict`);
    check("pid", "ok", "no server process on this port");
  }

  // Pid files: a pid that is no longer alive is stale and blocks restarts
  // that trust it (headroom proxy, mitm, cloudflared, runtime/*.pid).
  const pidFiles = [
    path.join(dataDir, "headroom", "proxy.pid"),
    path.join(dataDir, "mitm", ".mitm.pid"),
    path.join(dataDir, "tunnel", "cloudflared.pid"),
  ];
  try {
    const runtimeDir = path.join(dataDir, "runtime");
    if (fs.existsSync(runtimeDir)) {
      for (const f of fs.readdirSync(runtimeDir)) {
        if (f.endsWith(".pid")) pidFiles.push(path.join(runtimeDir, f));
      }
    }
  } catch { /* unreadable runtime dir — the runtime-dir row already reports it */ }
  const stale = [];
  const live = [];
  for (const file of pidFiles) {
    if (!fs.existsSync(file)) continue;
    const pid = readPidFile(file);
    if (pid === null) { stale.push(`${file} (unreadable)`); continue; }
    if (isPidAlive(pid)) live.push(`${file} → pid ${pid}`);
    else stale.push(`${file} → pid ${pid} (dead)`);
  }
  if (stale.length) {
    check("pid-files", "warn", `stale pid file(s): ${stale.join("; ")}`,
      `rm ${stale.map((s) => s.split(" ")[0]).join(" ")}`);
  } else {
    check("pid-files", "ok", live.length ? `all pid files live: ${live.join("; ")}` : "no pid files present");
  }

  // Failed-bind marker: a previous start that could not bind its port.
  // No writer exists in the server yet — the marker fires when one is
  // recorded; a live bind conflict is reported by socket-owner above.
  const markerPath = path.join(dataDir, "runtime", "failed-bind.json");
  const marker = readFailedBindMarker(markerPath);
  if (marker.present) {
    const when = marker.at ? ` at ${marker.at}` : "";
    const what = marker.error ? `: ${String(marker.error).slice(0, 160)}` : "";
    const port = marker.port || opts.port;
    check("failed-bind", "fail",
      `marker present (${markerPath}) — a previous start could not bind port ${port}${when}${what}`,
      `${fixForPort(port)}  — then rm ${markerPath}`);
  } else {
    check("failed-bind", "ok", "no failed-bind marker");
  }

  check("server", h.up ? "ok" : "warn", h.up ? `reachable, status ${h.status}${h.version ? `, version ${h.version}` : ""}` : "not reachable on this port (start it, or pass --port)",
    h.up ? null : `start the server, or check the owner with: ${fixForPort(opts.port)}`);

  if (opts.json) {
    console.log(JSON.stringify({ port: opts.port, checks: rows }, null, 2));
  } else {
    console.log(`\n9Router Pro doctor — port ${opts.port}\n`);
    for (const r of rows) {
      const mark = r.status === "ok" ? "✅" : r.status === "fail" ? "❌" : r.status === "warn" ? "⚠️" : "ℹ️";
      console.log(`${mark} ${r.name}: ${r.detail}`);
      if (r.fix) console.log(`   → fix: ${r.fix}`);
    }
    console.log("");
  }
  return rows.some((r) => r.status === "fail") ? 1 : 0;
}

module.exports = {
  run,
  resolveDataDir,
  fixForPort,
  isPidAlive,
  readPidFile,
  parseProcNetTcp,
  findSocketOwner,
  checkDbFile,
  readFailedBindMarker,
};
