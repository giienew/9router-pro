import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { isPlainObject, parseJsonObject, stringifyJson } from "../helpers/jsonCol.js";
import { encryptValue, decryptValue } from "../../atRestCrypto.js";

// Proxy-pool credentials (the user:password embedded in proxyUrl) are
// encrypted at rest through the same atRestCrypto envelope as provider
// credentials (PRO_CREDENTIAL_KEY, AES-256-GCM). Only the password segment
// is encrypted, so the host/port stay readable for pool pickers and the
// value keeps working as a ProxyAgent URL after decryption on read.
// Without a key configured, encryptValue passes plaintext through — the
// same documented legacy fallback provider credentials use.
// Passwords containing a raw "@" must be URL-encoded when stored (standard
// URL userinfo rule); the split below takes the LAST "@" as the delimiter.
function splitProxyUrl(proxyUrl) {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)?([^/?#]*)([\s\S]*)$/.exec(proxyUrl || "");
  if (!m) return null;
  const authority = m[2] || "";
  const at = authority.lastIndexOf("@");
  if (at === -1) return { scheme: m[1] || "", user: null, password: null, hostport: authority, rest: m[3] || "" };
  const userinfo = authority.slice(0, at);
  const colon = userinfo.indexOf(":");
  if (colon === -1) return { scheme: m[1] || "", user: userinfo, password: null, hostport: authority.slice(at + 1), rest: m[3] || "" };
  return {
    scheme: m[1] || "",
    user: userinfo.slice(0, colon),
    password: userinfo.slice(colon + 1),
    hostport: authority.slice(at + 1),
    rest: m[3] || "",
  };
}

function joinProxyUrl(p, password) {
  const auth = p.user === null ? p.hostport : `${p.user}:${password}@${p.hostport}`;
  return `${p.scheme}${auth}${p.rest}`;
}

function isEnvelopeText(value) {
  if (typeof value !== "string" || !value.startsWith("{")) return false;
  try {
    const p = JSON.parse(value);
    return p && p.v === 1 && typeof p.iv === "string" && typeof p.tag === "string" && typeof p.data === "string";
  } catch { return false; }
}

export function encryptProxyUrl(proxyUrl) {
  if (typeof proxyUrl !== "string" || !proxyUrl) return proxyUrl;
  const p = splitProxyUrl(proxyUrl);
  if (!p || p.password === null || p.password === "") return proxyUrl;
  let decoded = p.password;
  try { decoded = decodeURIComponent(p.password); } catch { /* keep raw */ }
  if (isEnvelopeText(decoded)) return proxyUrl; // already encrypted: never double-wrap
  const enc = encryptValue(decoded);
  if (enc === decoded) return proxyUrl; // no key configured: legacy plaintext passthrough
  return joinProxyUrl(p, encodeURIComponent(enc));
}

export function decryptProxyUrl(proxyUrl) {
  if (typeof proxyUrl !== "string" || !proxyUrl) return proxyUrl;
  const p = splitProxyUrl(proxyUrl);
  if (!p || p.password === null || p.password === "") return proxyUrl;
  let decoded = p.password;
  try { decoded = decodeURIComponent(p.password); } catch { return proxyUrl; }
  if (!isEnvelopeText(decoded)) return proxyUrl; // legacy plaintext pool
  const dec = decryptValue(decoded);
  if (dec === decoded) return proxyUrl; // key absent: leave the envelope intact, never corrupt it
  // Re-encode: a decrypted password may itself contain "@" or ":".
  return joinProxyUrl(p, encodeURIComponent(dec));
}

// ─── Public (response) shape ─────────────────────────────────────────
// Pool rows carry the decrypted proxy password; API responses must never
// echo it back to the browser. maskProxyUrlPassword keeps scheme/user/host
// recognizable (edit form, pickers) and replaces only the password segment,
// for both scheme://user:pass@host and bare user:pass@host forms.
export function maskProxyUrlPassword(proxyUrl) {
  if (typeof proxyUrl !== "string" || !proxyUrl) return proxyUrl;
  const parts = splitProxyUrl(proxyUrl);
  if (!parts || parts.password === null || parts.password === "") return proxyUrl;
  return joinProxyUrl(parts, "***");
}

export function hasMaskedProxyPassword(proxyUrl) {
  if (typeof proxyUrl !== "string" || !proxyUrl) return false;
  const parts = splitProxyUrl(proxyUrl);
  return !!parts && parts.password === "***";
}

// Strip embedded proxy credentials from free-text errors (undici/ProxyAgent
// messages can embed the full proxy URL). Also removes this pool's own
// password literal (raw + URL-encoded) wherever it appears.
export function sanitizeProxyErrorText(text, proxyUrl) {
  if (typeof text !== "string" || !text) return text;
  let out = text.replace(/(\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+):[^/\s@]*@/g, "$1:***@");
  const parts = typeof proxyUrl === "string" ? splitProxyUrl(proxyUrl) : null;
  if (parts?.password) {
    let decoded = parts.password;
    try { decoded = decodeURIComponent(parts.password); } catch { /* keep raw */ }
    for (const secret of new Set([parts.password, decoded, encodeURIComponent(decoded)])) {
      if (secret && secret.length >= 4 && secret !== "***") out = out.split(secret).join("***");
    }
  }
  return out;
}

// The only pool shape API routes may return. Internal callers (rotation,
// connection resolution, health job) keep using the raw row.
export function toPublicProxyPool(pool) {
  if (!pool || typeof pool !== "object") return pool;
  return {
    ...pool,
    proxyUrl: maskProxyUrlPassword(pool.proxyUrl),
    lastError: pool.lastError ? sanitizeProxyErrorText(pool.lastError, pool.proxyUrl) : pool.lastError,
  };
}

function rowToPool(row) {
  if (!row) return null;
  const extra = parseJsonObject(row.data);
  if (typeof extra.proxyUrl === "string") extra.proxyUrl = decryptProxyUrl(extra.proxyUrl);
  return {
    ...extra,
    id: row.id,
    isActive: row.isActive === 1 || row.isActive === true,
    testStatus: row.testStatus,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function poolToRow(p) {
  const { id, isActive, testStatus, createdAt, updatedAt, ...rest } = p;
  if (typeof rest.proxyUrl === "string") rest.proxyUrl = encryptProxyUrl(rest.proxyUrl);
  return {
    id,
    isActive: isActive === false ? 0 : 1,
    testStatus: testStatus ?? null,
    data: stringifyJson(rest),
    createdAt,
    updatedAt,
  };
}

function upsert(db, p) {
  const r = poolToRow(p);
  db.run(
    `INSERT INTO proxyPools(id, isActive, testStatus, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       isActive=excluded.isActive, testStatus=excluded.testStatus,
       data=excluded.data, updatedAt=excluded.updatedAt`,
    [r.id, r.isActive, r.testStatus, r.data, r.createdAt, r.updatedAt]
  );
}

// Proxy URLs are consumed by undici's ProxyAgent, which only speaks
// http/https. A bare `host:port` (or `user:pass@host:port`) is normalized
// to http:// at use time. Any other scheme (ftp://, socks5://, ...) would
// fail confusingly at request time, so reject it at creation/update.
// Returns an error string, or null when the URL is acceptable.
export function validateProxyUrl(proxyUrl) {
  const value = typeof proxyUrl === "string" ? proxyUrl.trim() : "";
  if (!value) return "Proxy URL is required";
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(value);
  if (schemeMatch && schemeMatch[1].toLowerCase() !== "http" && schemeMatch[1].toLowerCase() !== "https") {
    return "Proxy URL scheme must be http:// or https://";
  }
  let parsed;
  try {
    parsed = new URL(schemeMatch ? value : `http://${value}`);
  } catch {
    return "Proxy URL is not a valid URL";
  }
  if (!parsed.hostname) {
    return "Proxy URL must include a host";
  }
  return null;
}

export async function getProxyPools(filter = {}) {
  const db = await getAdapter();
  const where = [];
  const params = [];
  if (filter.isActive !== undefined) { where.push("isActive = ?"); params.push(filter.isActive ? 1 : 0); }
  if (filter.testStatus) { where.push("testStatus = ?"); params.push(filter.testStatus); }
  const sql = `SELECT * FROM proxyPools${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
  const list = db.all(sql, params).map(rowToPool);
  list.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
  return list;
}

export async function getProxyPoolById(id) {
  const db = await getAdapter();
  return rowToPool(db.get(`SELECT * FROM proxyPools WHERE id = ?`, [id]));
}

export async function createProxyPool(data) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const pool = {
    id: data.id || uuidv4(),
    name: data.name,
    proxyUrl: data.proxyUrl,
    noProxy: data.noProxy || "",
    type: data.type || "http",
    isActive: data.isActive !== undefined ? data.isActive : true,
    strictProxy: data.strictProxy === true,
    testStatus: data.testStatus || "unknown",
    lastTestedAt: data.lastTestedAt || null,
    lastError: data.lastError || null,
    createdAt: now,
    updatedAt: now,
  };
  upsert(db, pool);
  return pool;
}

export async function updateProxyPool(id, data) {
  const db = await getAdapter();
  let result = null;
  const { id: _ignoredId, createdAt: _ignoredCreatedAt, ...safeData } = data || {};
  db.transaction(() => {
    const row = db.get(`SELECT * FROM proxyPools WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToPool(row), ...safeData, id, updatedAt: new Date().toISOString() };
    upsert(db, merged);
    result = merged;
  });
  return result;
}

export async function deleteProxyPool(id) {
  const db = await getAdapter();
  let removed = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM proxyPools WHERE id = ?`, [id]);
    if (!row) return;
    removed = rowToPool(row);
    db.run(`DELETE FROM proxyPools WHERE id = ?`, [id]);
  });
  return removed;
}

export async function deleteProxyPoolsByIds(ids) {
  if (!Array.isArray(ids) || !ids.length) return 0;
  const db = await getAdapter();
  let changes = 0;
  db.transaction(() => {
    for (const id of ids) {
      const info = db.run(`DELETE FROM proxyPools WHERE id = ?`, [id]);
      changes += info?.changes ?? 0;
    }
  });
  return changes;
}

// Delete EVERY proxy pool and unpin every connection bound to a pool (back
// to DIRECT), in a single transaction. Unlike deleteProxyPoolsByIds, bound
// pools are NOT skipped — unpinning is the point. Other providerSpecificData
// fields on the connection are preserved; only proxyPoolId is cleared.
// Returns { deletedPools, unpinnedConnections }.
export async function deleteAllProxyPools() {
  const db = await getAdapter();
  let deletedPools = 0;
  let unpinnedConnections = 0;
  const now = new Date().toISOString();
  db.transaction(() => {
    const bound = db.all(
      `SELECT id, data FROM providerConnections WHERE json_valid(data) AND json_extract(data, '$.providerSpecificData.proxyPoolId') IS NOT NULL`
    );
    for (const row of bound) {
      const data = parseJsonObject(row.data);
      const spec = { ...(isPlainObject(data.providerSpecificData) ? data.providerSpecificData : {}) };
      spec.proxyPoolId = null;
      data.providerSpecificData = spec;
      db.run(
        `UPDATE providerConnections SET data = ?, updatedAt = ? WHERE id = ?`,
        [stringifyJson(data), now, row.id]
      );
    }
    unpinnedConnections = bound.length;
    const info = db.run(`DELETE FROM proxyPools`);
    deletedPools = info?.changes ?? 0;
  });
  return { deletedPools, unpinnedConnections };
}

// Bulk import in one transaction: dedupes against existing pools and within
// the batch (same proxyUrl + noProxy key the dashboard used client-side,
// but server-side so the full credential list never ships to the browser
// and 1000 lines are one request, not 1000). Invalid entries are counted,
// not fatal. Returns { created, skipped, failed, errors } (errors capped).
export async function bulkCreateProxyPools(entries) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  let created = 0;
  let skipped = 0;
  let failed = 0;
  const errors = [];
  db.transaction(() => {
    const existingKeys = new Set(
      db.all(`SELECT * FROM proxyPools`).map(rowToPool)
        .map((pool) => `${(typeof pool.proxyUrl === "string" ? pool.proxyUrl : "").trim()}|||${(typeof pool.noProxy === "string" ? pool.noProxy : "").trim()}`)
    );
    entries.forEach((entry, index) => {
      const name = typeof entry?.name === "string" ? entry.name.trim().slice(0, 200) : "";
      const proxyUrl = typeof entry?.proxyUrl === "string" ? entry.proxyUrl.trim() : "";
      const invalid = !name ? "Name is required" : hasMaskedProxyPassword(proxyUrl) ? "Proxy password is masked; paste the full proxy URL" : validateProxyUrl(proxyUrl);
      if (invalid) {
        failed += 1;
        if (errors.length < 20) errors.push({ index, error: invalid });
        return;
      }
      const key = `${proxyUrl}|||`;
      if (existingKeys.has(key)) { skipped += 1; return; }
      existingKeys.add(key);
      upsert(db, {
        id: uuidv4(), name, proxyUrl, noProxy: "", type: "http",
        isActive: true, strictProxy: false, testStatus: "unknown",
        lastTestedAt: null, lastError: null, createdAt: now, updatedAt: now,
      });
      created += 1;
    });
  });
  return { created, skipped, failed, errors };
}

// Bulk activate/deactivate in one transaction (dashboard bulk actions used
// to fire one PUT per pool — 1000 sequential requests from a phone).
export async function bulkSetProxyPoolsActive(ids, isActive) {
  if (!Array.isArray(ids) || !ids.length) return 0;
  const db = await getAdapter();
  const now = new Date().toISOString();
  let changed = 0;
  db.transaction(() => {
    for (const id of ids) {
      const row = db.get(`SELECT * FROM proxyPools WHERE id = ?`, [id]);
      if (!row) continue;
      upsert(db, { ...rowToPool(row), isActive: isActive === true, updatedAt: now });
      changed += 1;
    }
  });
  return changed;
}
