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
//   KRYZEN_PROXY_DAY_TOKENS    global tokens/day           (unlimited; supplier controls quota)
//   KRYZEN_PROXY_MAX_INFLIGHT  global concurrent chats     (64)
//   KRYZEN_PROXY_MAX_INFLIGHT_IP per-IP concurrent chats   (8)
//   KRYZEN_PROXY_TRUST_XFF     "1" only behind a trusted reverse
//                              proxy that sets X-Forwarded-For
//                              itself; default off (CF header only)
//   KRYZEN_PROXY_BLOCKED_IPS   comma-separated blocklist
//   KRYZEN_PROXY_STATE         state file path             (./state.json)
// Invalid numeric env values fall back to the defaults above — a typo
// must never turn a cap into NaN, which compares false against every
// limit and would silently make the supply unlimited.
import http from "node:http";
import fs from "node:fs";
import net from "node:net";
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

// Fail-closed numeric env parsing: unset/empty keeps the default, and
// anything non-finite or out of range (NaN from "abc", 0, negatives)
// also falls back to the default instead of disabling the cap.
function parseLimit(raw, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (raw === undefined || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return Math.floor(n);
}

function envLimit(name, fallback, range) {
  const raw = process.env[name];
  const value = parseLimit(raw, fallback, range);
  if (raw !== undefined && String(raw).trim() !== "" && value === fallback
      && Number(raw) !== fallback) {
    console.error(`kryzen-proxy: invalid ${name}, using default ${fallback}`);
  }
  return value;
}

const PORT = envLimit("PORT", 20129, { min: 1, max: 65535 });
const RPM = envLimit("KRYZEN_PROXY_RPM", 30);
const IP_DAY_REQ = envLimit("KRYZEN_PROXY_IP_DAY_REQ", 1000);
const IP_DAY_TOKENS = envLimit("KRYZEN_PROXY_IP_DAY_TOKENS", 10_000_000);
const DAY_TOKENS = envLimit("KRYZEN_PROXY_DAY_TOKENS", Number.MAX_SAFE_INTEGER);
const MAX_INFLIGHT = envLimit("KRYZEN_PROXY_MAX_INFLIGHT", 64);
const MAX_INFLIGHT_IP = envLimit("KRYZEN_PROXY_MAX_INFLIGHT_IP", 8);
const TRUST_XFF = /^(1|true|yes)$/i.test(process.env.KRYZEN_PROXY_TRUST_XFF || "");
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

function addTokens(ip, tokens) {
  if (!tokens || tokens <= 0) return;
  ipBucket(ip).dayTokens += tokens;
  state.globalTokens += tokens;
  saveState();
}

// In-flight reservations. Token usage is only known after a chat
// finishes, so checking the caps against settled tokens alone lets a
// burst of concurrent requests all pass before any of them is counted
// and overshoot the daily caps by the whole burst. Admission therefore
// reserves an estimated token amount (counted against both caps until
// release reconciles it with the real usage) and bounds concurrency
// itself, per IP and globally. In-memory only: a restart kills the
// in-flight requests along with the reservations.
const inFlight = { total: 0, byIp: new Map() }; // ip -> { count, tokens }
const inFlightFor = (ip) => inFlight.byIp.get(ip) || { count: 0, tokens: 0 };
const exceedsCap = (used, reserved, cap) => used >= cap || used + reserved > cap;

// Admits one chat request or returns { error }. Direct loopback
// callers (the owner's own router on this box, no proxy headers)
// aggregate every local user behind one address, so per-IP caps would
// throttle the whole instance as if it were a single abuser while
// direct public callers each get a full bucket. Loopback skips the
// per-IP caps; the blocklist, the global daily token cap (including
// reservations) and the global concurrency cap still apply.
// On admission the caller MUST call release(actualTokens) exactly
// once when the request ends, success or failure.
function acquireLimits(ip, { loopbackDirect = false, reserveTokens = 0 } = {}) {
  if (BLOCKED.has(ip)) return { error: "blocked" };
  rollDay();
  const reserve = Math.max(0, Math.floor(reserveTokens) || 0);
  const mine = inFlightFor(ip);
  const globalReserved = [...inFlight.byIp.values()]
    .reduce((sum, e) => sum + e.tokens, 0);
  if (exceedsCap(state.globalTokens, globalReserved + reserve, DAY_TOKENS)) {
    return { error: "global-day-tokens" };
  }
  if (inFlight.total >= MAX_INFLIGHT) return { error: "concurrency" };
  let bucket = null;
  if (!loopbackDirect) {
    bucket = ipBucket(ip);
    const now = Date.now();
    if (now - bucket.minuteStart >= 60_000) { bucket.minute = 0; bucket.minuteStart = now; }
    if (bucket.minute >= RPM) return { error: "rate" };
    if (bucket.dayReq >= IP_DAY_REQ) return { error: "ip-day-req" };
    if (exceedsCap(bucket.dayTokens, mine.tokens + reserve, IP_DAY_TOKENS)) {
      return { error: "ip-day-tokens" };
    }
    if (mine.count >= MAX_INFLIGHT_IP) return { error: "concurrency" };
  }
  if (bucket) {
    bucket.minute += 1;
    bucket.dayReq += 1;
    saveState();
  }
  inFlight.total += 1;
  inFlight.byIp.set(ip, { count: mine.count + 1, tokens: mine.tokens + reserve });
  let released = false;
  return {
    error: null,
    release(actualTokens = 0) {
      if (released) return;
      released = true;
      inFlight.total = Math.max(0, inFlight.total - 1);
      const cur = inFlightFor(ip);
      const next = {
        count: Math.max(0, cur.count - 1),
        tokens: Math.max(0, cur.tokens - reserve),
      };
      if (next.count === 0 && next.tokens === 0) inFlight.byIp.delete(ip);
      else inFlight.byIp.set(ip, next);
      addTokens(ip, actualTokens);
    },
  };
}

// Admission check without holding a reservation (tests / probes).
function checkLimits(ip, options = {}) {
  const admission = acquireLimits(ip, options);
  if (admission.error) return admission.error;
  admission.release(0);
  return null;
}

// Estimated tokens to reserve for one chat: prompt bytes from
// Content-Length (~4 bytes/token) plus a fixed output allowance,
// capped so an absurd declared size cannot lock an IP out of its own
// bucket. Actual usage reconciles at release; the concurrency caps
// bound whatever a single reply exceeds its estimate by.
const RESERVE_OUTPUT_TOKENS = 4096;
const RESERVE_MAX_TOKENS = 262_144;
function estimateReserve(req) {
  const declared = Number(req.headers?.["content-length"]);
  const promptTokens = Number.isFinite(declared) && declared > 0
    ? Math.ceil(declared / 4)
    : RESERVE_OUTPUT_TOKENS;
  return Math.min(RESERVE_MAX_TOKENS, promptTokens + RESERVE_OUTPUT_TOKENS);
}

// --- helpers --------------------------------------------------------------
function clientIp(req, { trustXff = TRUST_XFF } = {}) {
  // Bound to loopback behind cloudflared: CF-Connecting-IP is set by
  // the Cloudflare edge and cannot be spoofed through the tunnel, so
  // it is the one forwarded header trusted by default.
  // X-Forwarded-For is client-controlled unless a trusted reverse
  // proxy in front overwrites it — believing it by default would let
  // any caller rotate fake IPs and walk around every per-IP cap, so
  // it is honored only with KRYZEN_PROXY_TRUST_XFF=1. Forwarded values
  // must parse as IPs; garbage falls back to the socket address
  // instead of becoming a bucket key / log line.
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && net.isIP(cf.trim())) return cf.trim();
  if (trustXff) {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string") {
      const first = xff.split(",")[0].trim();
      if (net.isIP(first)) return first;
    }
  }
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
  if (res.destroyed || res.writableEnded) return;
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
  "global-day-tokens": "Supply komunitas Kryzen Team Free hari ini telah habis. Mohon tunggu hingga bantuan supply berikutnya tersedia, lalu coba lagi. Silakan hubungi Nasir di 0823-5303-5070 selaku supplier key yang menangani provider Kryzen. Terima kasih atas pengertian Anda.",
  concurrency: "Terlalu banyak permintaan bersamaan. Mohon tunggu sebentar, lalu coba lagi.",
};

// Reads the request body. Rejects "client-disconnected" when the
// caller goes away first (res destroyed / req aborted) so the handler
// never spends upstream supply on a reply nobody is waiting for, and
// settles exactly once whatever order end/error/close arrive in.
function readBody(req, res) {
  return new Promise((resolve, reject) => {
    if (res?.destroyed || req.destroyed) {
      reject(new Error("client-disconnected"));
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    req.on("data", (c) => {
      if (settled) return;
      size += c.length;
      if (size > MAX_BODY) {
        settle(reject, new Error("body-too-large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => settle(resolve, Buffer.concat(chunks)));
    req.on("error", (error) => settle(reject, error));
    req.on("aborted", () => settle(reject, new Error("client-disconnected")));
    res?.once?.("close", () => {
      if (!res.writableEnded) settle(reject, new Error("client-disconnected"));
    });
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

// The supply key must never leave this process. Upstream error
// bodies routinely echo the credential back ("invalid api key:
// <key>") in JSON, plain text, or HTML, so every relayed body —
// chat, models, usage, JSON or not — is scrubbed for the literal key
// (and its URL-encoded form) before it reaches the caller.
const SECRET_VARIANTS = [...new Set(
  [UPSTREAM_KEY, encodeURIComponent(UPSTREAM_KEY)].filter(Boolean),
)];
const REDACTED = "[redacted]";

function redactSecrets(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  for (const variant of SECRET_VARIANTS) {
    if (out.includes(variant)) out = out.split(variant).join(REDACTED);
  }
  return out;
}

// Strip anything credential-shaped before relaying upstream JSON
// (the upstream /usage payload echoes the supply key), and scrub the
// literal key out of every remaining string value and field name.
function stripSecrets(value) {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(key|api_?key|token|secret|authorization)$/i.test(k)) continue;
      out[redactSecrets(k)] = stripSecrets(v);
    }
    return out;
  }
  return value;
}

// Streaming counterpart for chat replies: replaces the key in a byte
// stream even when it is split across chunk boundaries, by holding
// back only the longest suffix that is a proper prefix of the key
// (usually zero bytes, so SSE events are not delayed).
function createStreamRedactor() {
  const variants = SECRET_VARIANTS.map((v) => Buffer.from(v, "utf8"));
  const marker = Buffer.from(REDACTED, "utf8");
  let pending = Buffer.alloc(0);
  const scrub = (buf) => {
    let out = buf;
    for (const variant of variants) {
      let idx = out.indexOf(variant);
      if (idx === -1) continue;
      const parts = [];
      let from = 0;
      while (idx !== -1) {
        parts.push(out.subarray(from, idx), marker);
        from = idx + variant.length;
        idx = out.indexOf(variant, from);
      }
      parts.push(out.subarray(from));
      out = Buffer.concat(parts);
    }
    return out;
  };
  const holdback = (buf) => {
    let hold = 0;
    for (const variant of variants) {
      const max = Math.min(variant.length - 1, buf.length);
      for (let k = max; k > hold; k--) {
        if (buf.subarray(buf.length - k).equals(variant.subarray(0, k))) {
          hold = k;
          break;
        }
      }
    }
    return hold;
  };
  return {
    push(chunk) {
      const buf = scrub(Buffer.concat([pending, Buffer.from(chunk)]));
      const hold = holdback(buf);
      pending = buf.subarray(buf.length - hold);
      return buf.subarray(0, buf.length - hold);
    },
    flush() {
      const out = scrub(pending);
      pending = Buffer.alloc(0);
      return out;
    },
  };
}

const cache = new Map(); // path -> { at, status, body, contentType }
async function cachedGet(req, res, upstreamPath, ip) {
  const hit = cache.get(upstreamPath);
  if (hit && Date.now() - hit.at < 60_000) {
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(hit.status, { "content-type": hit.contentType });
      res.end(hit.body);
    }
    return;
  }
  const upstream = await fetch(`${UPSTREAM}${upstreamPath}`, {
    headers: upstreamHeaders(req),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await upstream.text();
  const contentType = upstream.headers.get("content-type") || "application/json";
  let body;
  try {
    const parsed = stripSecrets(JSON.parse(text));
    // Upstream /usage rows carry internal connection ids — relay
    // totals only, that is all the dashboard quota card reads.
    body = JSON.stringify(upstreamPath.startsWith("/usage") && parsed?.totals
      ? { totals: parsed.totals }
      : parsed);
  } catch {
    // Non-JSON upstream body (HTML/plain-text error page): still
    // scrub the supply key before relaying a single byte of it.
    body = redactSecrets(text);
  }
  if (upstream.ok) {
    cache.set(upstreamPath, { at: Date.now(), status: upstream.status, body, contentType });
  }
  console.log(`kryzen-proxy GET ${upstreamPath} ip=${ip} status=${upstream.status}`);
  if (!res.destroyed && !res.writableEnded) {
    res.writeHead(upstream.status, { "content-type": contentType });
    res.end(body);
  }
}

async function chatCompletions(req, res, ip, { loopbackDirect = false } = {}) {
  // Admission first: caps, concurrency and the token reservation are
  // all claimed before the body is read or upstream is touched, and
  // released (reconciled with real usage) in the finally below.
  const admission = acquireLimits(ip, {
    loopbackDirect,
    reserveTokens: estimateReserve(req),
  });
  if (admission.error) {
    console.log(`kryzen-proxy limited ip=${ip} reason=${admission.error}`);
    return sendError(res, 429, LIMIT_MESSAGES[admission.error], admission.error);
  }
  const started = Date.now();
  let settledTokens = 0;
  try {
    const raw = await readBody(req, res);
    if (res.destroyed) return;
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
      sendError(res, 502, LIMIT_MESSAGES["global-day-tokens"], "supply_unavailable");
      console.log(`kryzen-proxy POST /chat/completions ip=${ip} upstream-error=${error?.name || "error"}`);
      return;
    }
    const contentType = upstream.headers.get("content-type") || "application/json";
    const isSse = contentType.includes("text/event-stream");
    // Non-SSE error bodies are buffered (bounded) so credential-shaped
    // JSON fields can be stripped, not just the literal key; success
    // and SSE bodies stream through the byte redactor untouched
    // otherwise. An error body past the buffer cap falls back to
    // streaming redaction — the literal key is scrubbed either way.
    const bufferError = !upstream.ok && !isSse;
    const ERROR_BUFFER_MAX = 1024 * 1024;
    const redactor = createStreamRedactor();
    const writeHead = () => {
      if (!res.destroyed && !res.writableEnded && !res.headersSent) {
        res.writeHead(upstream.status, { "content-type": contentType, "cache-control": "no-store" });
      }
    };
    const writeChunk = (chunk) => {
      if (!chunk.length || res.destroyed || res.writableEnded) return;
      writeHead();
      res.write(chunk);
    };
    if (!bufferError) writeHead();

    let responseBytes = 0;
    let usageTokens = null;
    let tail = "";
    const errorChunks = [];
    let errorBytes = 0;
    let errorOverflow = false;
    try {
      for await (const chunk of upstream.body) {
        responseBytes += chunk.length;
        // Scan SSE/JSON tail for a usage block without buffering all.
        tail = (tail + Buffer.from(chunk).toString("utf8")).slice(-8192);
        const m = tail.match(/"total_tokens"\s*:\s*(\d+)/g);
        if (m) usageTokens = Number(m[m.length - 1].match(/(\d+)$/)[1]);
        if (bufferError && !errorOverflow) {
          errorChunks.push(Buffer.from(chunk));
          errorBytes += chunk.length;
          if (errorBytes > ERROR_BUFFER_MAX) {
            errorOverflow = true;
            writeChunk(redactor.push(Buffer.concat(errorChunks)));
            errorChunks.length = 0;
          }
        } else {
          writeChunk(redactor.push(chunk));
        }
      }
    } catch { /* client or upstream went away mid-stream */ }
    clearTimeout(timer);

    if (bufferError && !errorOverflow) {
      const text = Buffer.concat(errorChunks).toString("utf8");
      let out;
      try { out = JSON.stringify(stripSecrets(JSON.parse(text))); }
      catch { out = redactSecrets(text); }
      if (!res.destroyed && !res.writableEnded) {
        writeHead();
        res.end(out);
      }
    } else {
      writeChunk(redactor.flush());
      if (!res.destroyed && !res.writableEnded) {
        writeHead();
        res.end();
      }
    }

    const tokens = usageTokens ?? Math.ceil((raw.length + responseBytes) / 4);
    if (upstream.ok) settledTokens = tokens;
    console.log(`kryzen-proxy POST /chat/completions ip=${ip} status=${upstream.status} tokens=${tokens} ms=${Date.now() - started}`);
  } finally {
    admission.release(settledTokens);
  }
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
      return await chatCompletions(req, res, ip, { loopbackDirect: isDirectLoopback(req) });
    }
    // models/usage: cheap, cached, minute-rate-limited only via cache.
    return await cachedGet(req, res, isModels ? "/models" : "/usage?limit=1", ip);
  } catch (error) {
    if (error?.message === "client-disconnected" || res.destroyed) return;
    if (error?.message === "body-too-large") return sendError(res, 413, "Request body too large", "body_too_large");
    console.log(`kryzen-proxy error ip=${ip} ${error?.name || "error"}`);
    if (!res.headersSent && !res.destroyed) sendError(res, 502, LIMIT_MESSAGES["global-day-tokens"], "supply_unavailable");
  }
});

// Exported for tests; importing this module must not bind a port.
// PM2 fork mode runs its own container as argv[1] and puts the script
// path in pm_exec_path, so both count as "run as main".
export {
  acquireLimits, checkLimits, clientIp, createStreamRedactor,
  estimateReserve, isDirectLoopback, parseLimit, readBody,
  redactSecrets, stripSecrets,
};

const selfPath = fileURLToPath(import.meta.url);
const runAsMain = [process.argv[1], process.env.pm_exec_path]
  .some((p) => p && path.resolve(p) === selfPath);
if (runAsMain) {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`kryzen-proxy listening on 127.0.0.1:${PORT} rpm=${RPM} ipDayReq=${IP_DAY_REQ} ipDayTokens=${IP_DAY_TOKENS} dayTokens=${DAY_TOKENS}`);
  });
}
