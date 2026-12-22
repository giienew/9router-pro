// Kryzen Team Free — community supply proxy.
//
// Holds the donated upstream base URL + API key in server environment
// ONLY (see .env next to this file, mode 600, never committed), so the
// 9Router Pro code that ships to users contains no supply credential
// at all. Routers call this proxy; anyone who copies the router code
// only gets this proxy's public address, and abuse is bounded here:
//
//   - per-IP rate limit (requests/minute)
//   - per-IP daily request + token caps
//   - global daily token cap (protects the donated supply)
//   - optional per-IP blocklist
// Direct loopback callers (same-box router, no proxy headers) skip the
// per-IP caps — they aggregate all local users behind one address —
// but still count toward the global cap.
//
// Rotating the supply key = edit .env + restart this process. No
// router release needed. Counters persist in state.json so a restart
// does not reset the daily caps.
//
// Env:
//   KRYZEN_UPSTREAM_BASE_URL   e.g. https://upstream.example/v1 (required)
//   KRYZEN_UPSTREAM_API_KEY    donated supply key (required)
//   PORT                       default 20129 (binds 127.0.0.1; front
//                              it with a tunnel / reverse proxy)
//   KRYZEN_PROXY_RPM           per-IP requests/minute      (30)
//   KRYZEN_PROXY_IP_DAY_REQ    per-IP requests/day         (1000)
//   KRYZEN_PROXY_IP_DAY_TOKENS per-IP tokens/day           (10_000_000)
//   KRYZEN_PROXY_DAY_TOKENS    global tokens/day           (300_000_000)
//   KRYZEN_PROXY_BLOCKED_IPS   comma-separated blocklist
//   KRYZEN_PROXY_STATE         state file path             (./state.json)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Minimal .env loader (KEY=value lines) so PM2 needs no env plumbing
// and the secret never appears in process listings / pm2 dump.
try {
  for (const line of fs.readFileSync(path.join(HERE, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} catch { /* env may come from the real environment instead */ }

const UPSTREAM = (process.env.KRYZEN_UPSTREAM_BASE_URL || "").replace(/\/+$/, "");
const UPSTREAM_KEY = process.env.KRYZEN_UPSTREAM_API_KEY || "";
if (!UPSTREAM || !UPSTREAM_KEY) {
  console.error("kryzen-proxy: KRYZEN_UPSTREAM_BASE_URL and KRYZEN_UPSTREAM_API_KEY are required");
  process.exit(1);
}

const PORT = Number(process.env.PORT || 20129);
const RPM = Number(process.env.KRYZEN_PROXY_RPM || 30);
const IP_DAY_REQ = Number(process.env.KRYZEN_PROXY_IP_DAY_REQ || 1000);
const IP_DAY_TOKENS = Number(process.env.KRYZEN_PROXY_IP_DAY_TOKENS || 10_000_000);
const DAY_TOKENS = Number(process.env.KRYZEN_PROXY_DAY_TOKENS || 300_000_000);
const BLOCKED = new Set((process.env.KRYZEN_PROXY_BLOCKED_IPS || "").split(",").map((s) => s.trim()).filter(Boolean));
const STATE_PATH = process.env.KRYZEN_PROXY_STATE || path.join(HERE, "state.json");
const MAX_BODY = 8 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 180_000;

// --- counters -------------------------------------------------------------
const today = () => new Date().toISOString().slice(0, 10); // UTC day
let state = { day: today(), globalTokens: 0, ips: {} };
try {
  const saved = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  if (saved && saved.day === state.day) state = saved;
} catch { /* fresh state */ }

let saveTimer = null;
function saveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { fs.writeFileSync(STATE_PATH, JSON.stringify(state), { mode: 0o600 }); } catch { /* best effort */ }
  }, 1000);
  saveTimer.unref?.();
}

function rollDay() {
  if (state.day !== today()) {
    state = { day: today(), globalTokens: 0, ips: {} };
    saveState();
  }
}

function ipBucket(ip) {
  rollDay();
  if (!state.ips[ip]) state.ips[ip] = { minute: 0, minuteStart: 0, dayReq: 0, dayTokens: 0 };
  return state.ips[ip];
}

// Returns an error string when the request must be rejected, else null.
// Direct loopback callers (the owner's own router on this box, no proxy
// headers) aggregate every local user behind one address, so per-IP caps
// would throttle the whole instance as if it were a single abuser while
// direct public callers each get a full bucket. Loopback skips the per-IP
// caps; the global daily token cap and the blocklist still apply.
function checkLimits(ip, { loopbackDirect = false } = {}) {
  if (BLOCKED.has(ip)) return "blocked";
  if (loopbackDirect) {
    rollDay();
    if (state.globalTokens >= DAY_TOKENS) return "global-day-tokens";
    return null;
  }
  const b = ipBucket(ip);
  const now = Date.now();
  if (now - b.minuteStart >= 60_000) { b.minute = 0; b.minuteStart = now; }
  if (b.minute >= RPM) return "rate";
  if (b.dayReq >= IP_DAY_REQ) return "ip-day-req";
  if (b.dayTokens >= IP_DAY_TOKENS) return "ip-day-tokens";
  if (state.globalTokens >= DAY_TOKENS) return "global-day-tokens";
  b.minute += 1;
  b.dayReq += 1;
  saveState();
  return null;
}

function addTokens(ip, tokens) {
  if (!tokens || tokens <= 0) return;
  ipBucket(ip).dayTokens += tokens;
  state.globalTokens += tokens;
  saveState();
}

// --- helpers --------------------------------------------------------------
function clientIp(req) {
  // Bound to loopback behind cloudflared: CF-Connecting-IP is set by
  // the Cloudflare edge and cannot be spoofed through the tunnel.
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf.trim()) return cf.trim();
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
}

// True only for a same-box caller with no proxy headers at all. Any
// forwarded header means the request arrived through the tunnel/proxy
// (or is trying to spoof loopback via X-Forwarded-For), so it keeps
// the normal per-IP bucket keyed by the forwarded address.
function isDirectLoopback(req) {
  if (req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"]) return false;
  const remote = req.socket.remoteAddress || "";
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...extraHeaders });
  res.end(body);
}

function sendError(res, status, message, code) {
  sendJson(res, status, { error: { message, type: "kryzen_proxy_error", code } },
    status === 429 ? { "retry-after": "60" } : {});
}

const LIMIT_MESSAGES = {
  blocked: "Akses ke layanan Kryzen Team Free dibatasi untuk alamat IP ini.",
  rate: "Terlalu banyak permintaan. Mohon tunggu sebentar, lalu coba lagi.",
  "ip-day-req": "Batas permintaan harian untuk alamat IP ini telah tercapai. Mohon coba lagi besok.",
  "ip-day-tokens": "Batas token harian untuk alamat IP ini telah tercapai. Mohon coba lagi besok.",
  "global-day-tokens": "Supply komunitas Kryzen Team Free hari ini telah habis. Mohon tunggu hingga bantuan supply berikutnya tersedia, lalu coba lagi. Terima kasih atas pengertian Anda.",
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("body-too-large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function upstreamHeaders(req) {
  return {
    authorization: `Bearer ${UPSTREAM_KEY}`,
    "content-type": req.headers["content-type"] || "application/json",
    accept: req.headers.accept || "application/json",
    "user-agent": "9router-pro-kryzen-proxy",
  };
}

// Strip anything credential-shaped before relaying upstream JSON
// (the upstream /usage payload echoes the supply key).
function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(key|api_?key|token|secret|authorization)$/i.test(k)) continue;
      out[k] = stripSecrets(v);
    }
    return out;
  }
  return value;
}

const cache = new Map(); // path -> { at, status, body }
async function cachedGet(req, res, upstreamPath, ip) {
  const hit = cache.get(upstreamPath);
  if (hit && Date.now() - hit.at < 60_000) {
    res.writeHead(hit.status, { "content-type": "application/json" });
    res.end(hit.body);
    return;
  }
  const upstream = await fetch(`${UPSTREAM}${upstreamPath}`, {
    headers: upstreamHeaders(req),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await upstream.text();
  let body = text;
  try {
    const parsed = stripSecrets(JSON.parse(text));
    // Upstream /usage rows carry internal connection ids — relay
    // totals only, that is all the dashboard quota card reads.
    body = JSON.stringify(upstreamPath.startsWith("/usage") && parsed?.totals
      ? { totals: parsed.totals }
      : parsed);
  } catch { /* relay as-is */ }
  if (upstream.ok) cache.set(upstreamPath, { at: Date.now(), status: upstream.status, body });
  console.log(`kryzen-proxy GET ${upstreamPath} ip=${ip} status=${upstream.status}`);
  res.writeHead(upstream.status, { "content-type": "application/json" });
  res.end(body);
}

async function chatCompletions(req, res, ip) {
  const raw = await readBody(req);
  let payload = null;
  try { payload = JSON.parse(raw.toString("utf8")); } catch { /* relay raw */ }
  // Ask upstream for usage on streams so token caps count real usage;
  // fall back to a byte estimate when no usage chunk arrives.
  let body = raw;
  if (payload && payload.stream === true && !payload.stream_options) {
    payload.stream_options = { include_usage: true };
    body = Buffer.from(JSON.stringify(payload));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  req.on("close", () => controller.abort());
  const started = Date.now();
  let upstream;
  try {
    upstream = await fetch(`${UPSTREAM}/chat/completions`, {
      method: "POST",
      headers: upstreamHeaders(req),
      body,
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    if (!res.destroyed) sendError(res, 502, LIMIT_MESSAGES["global-day-tokens"], "supply_unavailable");
    console.log(`kryzen-proxy POST /chat/completions ip=${ip} upstream-error=${error?.name || "error"}`);
    return;
  }

  const contentType = upstream.headers.get("content-type") || "application/json";
  res.writeHead(upstream.status, { "content-type": contentType, "cache-control": "no-store" });

  let responseBytes = 0;
  let usageTokens = null;
  let tail = "";
  try {
    for await (const chunk of upstream.body) {
      responseBytes += chunk.length;
      // Scan SSE/JSON tail for a usage block without buffering all.
      tail = (tail + Buffer.from(chunk).toString("utf8")).slice(-8192);
      const m = tail.match(/"total_tokens"\s*:\s*(\d+)/g);
      if (m) usageTokens = Number(m[m.length - 1].match(/(\d+)$/)[1]);
      if (!res.destroyed) res.write(chunk);
    }
  } catch { /* client or upstream went away mid-stream */ }
  clearTimeout(timer);
  if (!res.destroyed) res.end();

  const tokens = usageTokens ?? Math.ceil((raw.length + responseBytes) / 4);
  if (upstream.ok) addTokens(ip, tokens);
  console.log(`kryzen-proxy POST /chat/completions ip=${ip} status=${upstream.status} tokens=${tokens} ms=${Date.now() - started}`);
}

const server = http.createServer(async (req, res) => {
  const ip = clientIp(req);
  const url = new URL(req.url || "/", "http://localhost");
  try {
    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, { ok: true, service: "kryzen-proxy" });
    }
    const isModels = req.method === "GET" && url.pathname === "/v1/models";
    const isUsage = req.method === "GET" && url.pathname === "/v1/usage";
    const isChat = req.method === "POST" && url.pathname === "/v1/chat/completions";
    if (!isModels && !isUsage && !isChat) {
      return sendError(res, 404, "Not found", "not_found");
    }
    if (isChat) {
      const limited = checkLimits(ip, { loopbackDirect: isDirectLoopback(req) });
      if (limited) {
        console.log(`kryzen-proxy limited ip=${ip} reason=${limited}`);
        return sendError(res, 429, LIMIT_MESSAGES[limited], limited);
      }
      return await chatCompletions(req, res, ip);
    }
    // models/usage: cheap, cached, minute-rate-limited only via cache.
    return await cachedGet(req, res, isModels ? "/models" : "/usage?limit=1", ip);
  } catch (error) {
    if (error?.message === "body-too-large") return sendError(res, 413, "Request body too large", "body_too_large");
    console.log(`kryzen-proxy error ip=${ip} ${error?.name || "error"}`);
    if (!res.headersSent && !res.destroyed) sendError(res, 502, LIMIT_MESSAGES["global-day-tokens"], "supply_unavailable");
  }
});

// Exported for tests; importing this module must not bind a port.
// PM2 fork mode runs its own container as argv[1] and puts the script
// path in pm_exec_path, so both count as "run as main".
export { checkLimits, clientIp, isDirectLoopback };

const selfPath = fileURLToPath(import.meta.url);
const runAsMain = [process.argv[1], process.env.pm_exec_path]
  .some((p) => p && path.resolve(p) === selfPath);
if (runAsMain) {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`kryzen-proxy listening on 127.0.0.1:${PORT} rpm=${RPM} ipDayReq=${IP_DAY_REQ} ipDayTokens=${IP_DAY_TOKENS} dayTokens=${DAY_TOKENS}`);
  });
}
