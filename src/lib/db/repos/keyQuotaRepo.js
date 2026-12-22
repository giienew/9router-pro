// Key Quotas (9Router Pro) — per-API-key token budgets.
// Two modes (PATCH-ABCE, 2026-11-19):
//   - rolling window: usage inside the last `windowHours` (24h/7d/30d).
//   - absolute (lifetime): `absolute === true` → usage counted since
//     `resetAt` (or epoch when absent); `windowHours` is kept as a formal
//     default and ignored. `windowHours: 0` still means all-time too
//     (legacy, from the Cristaline all-time window) so older quotas keep
//     working.
// `resetAt` (ISO string) is the manual-reset baseline: usage before it is
// ignored, so a reset zeroes the counter without deleting usageHistory.
//
//   scope "keyQuotas": key = api key id,
//   value = { enabled, limit, windowHours, costLimit?, absolute?, resetAt? }
//
// costLimit (P3-26, optional, USD) caps the same window's spend, summed
// from usageHistory.cost. Token and cost blocks are independent: hitting
// either one blocks the request.
//
// Enforcement is a soft, per-request pre-check in the chat handler
// (fail-open: a quota lookup error never blocks a chat).

import { makeKv } from "../helpers/kvStore.js";
import { getAdapter } from "../driver.js";
import { hashApiKey, isHashedApiKey } from "@/shared/utils/apiKey.js";

const quotasKv = makeKv("keyQuotas");

export const QUOTA_WINDOWS = [0, 24, 168, 720]; // 0 = all time, 24h, 7d, 30d

export function cleanQuota(raw) {
  if (!raw || typeof raw !== "object") return null;
  const limit = Math.floor(Number(raw.limit));
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const windowHours = QUOTA_WINDOWS.includes(Number(raw.windowHours)) ? Number(raw.windowHours) : 24;
  const out = { enabled: raw.enabled !== false, limit, windowHours };
  const costLimit = Number(raw.costLimit);
  if (Number.isFinite(costLimit) && costLimit > 0) out.costLimit = costLimit;
  // absolute (boolean): lifetime mode — usage counted since resetAt (or
  // epoch), windowHours ignored. Preserved verbatim like resetAt so a
  // quota PATCH that does not mention it keeps it.
  if (raw.absolute === true) out.absolute = true;
  // resetAt (ISO string): manual quota reset — usage before it is ignored.
  // Preserved verbatim so a quota PATCH that does not mention it keeps it.
  if (typeof raw.resetAt === "string" && !Number.isNaN(Date.parse(raw.resetAt))) {
    out.resetAt = raw.resetAt;
  }
  return out;
}

// Lifetime (all-time) quota: absolute mode, or the legacy windowHours 0.
export function isLifetimeQuota(quota) {
  if (!quota || typeof quota !== "object") return false;
  return quota.absolute === true || Number(quota.windowHours) === 0;
}

export async function getKeyQuota(keyId) {
  if (!keyId) return null;
  return cleanQuota(await quotasKv.get(keyId));
}

export async function getAllKeyQuotas() {
  const all = (await quotasKv.getAll?.()) || {};
  const out = {};
  for (const [id, raw] of Object.entries(all)) {
    const q = cleanQuota(raw);
    if (q) out[id] = q;
  }
  return out;
}

export async function setKeyQuota(keyId, quota) {
  const clean = cleanQuota(quota);
  if (!clean) {
    await quotasKv.remove(keyId);
    return null;
  }
  await quotasKv.set(keyId, clean);
  return clean;
}

export async function deleteKeyQuota(keyId) {
  await quotasKv.remove(keyId);
}

// Total tokens (prompt + completion) a raw key value burned inside the
// rolling window, summed from usageHistory (timestamps are ISO strings).
// `since` (ISO string, from quota.resetAt) is a floor: usage before it is
// ignored, so a manual reset zeroes the counter without deleting history.
// Lifetime mode (`absolute === true`, or legacy windowHours 0) = all time:
// no window cutoff, only `since` applies.
//
// Audit item 3 (pro.29): usageHistory.apiKey stores the PLAINTEXT key the
// client presented, but the dashboard passes the STORED value — which is
// now a hash (`sha256:...`) for migrated rows. A plain `WHERE apiKey = ?`
// then matches nothing and the display reads 0. So when `rawKey` is a
// stored hash, match rows whose apiKey hashes to it (JS filter over the
// window's rows). The hot enforcement path (checkKeyQuota) passes the
// presented plaintext and keeps the fast indexed equality query.
export async function getKeyUsageInWindow(rawKey, windowHours, since, absolute, clientIp) {
  if (!rawKey) return 0;
  const lifetime = absolute === true || Number(windowHours) === 0;
  const windowCutoff = lifetime ? 0 : Date.now() - Number(windowHours) * 3600 * 1000;
  const sinceMs = since ? Date.parse(since) : NaN;
  const cutoff = new Date(Math.max(windowCutoff, Number.isNaN(sinceMs) ? 0 : sinceMs)).toISOString();
  const db = await getAdapter();
  if (!isHashedApiKey(rawKey) && !clientIp) {
    const row = db.get(
      `SELECT COALESCE(SUM(COALESCE(promptTokens, 0) + COALESCE(completionTokens, 0)), 0) AS used
       FROM usageHistory WHERE apiKey = ? AND timestamp >= ?`,
      [rawKey, cutoff]
    );
    return Number(row?.used) || 0;
  }
  // Plaintext key (the hot TPM path): prefilter by apiKey in SQL so a
  // per-IP TPM check does not scan + hash every key's rows in the
  // window on every request. Only a stored hash needs the full scan.
  const rows = isHashedApiKey(rawKey)
    ? db.all(
      `SELECT apiKey, promptTokens, completionTokens, meta FROM usageHistory WHERE timestamp >= ?`,
      [cutoff]
    )
    : db.all(
      `SELECT apiKey, promptTokens, completionTokens, meta FROM usageHistory WHERE apiKey = ? AND timestamp >= ?`,
      [rawKey, cutoff]
    );
  let used = 0;
  for (const r of rows) {
    if (!r.apiKey || typeof r.apiKey !== "string") continue;
    if (r.apiKey !== rawKey && hashApiKey(r.apiKey) !== rawKey) continue;
    if (clientIp) {
      let ip = null;
      try { ip = JSON.parse(r.meta || "{}")?.clientIp || null; } catch { ip = null; }
      if ((ip || "unknown") !== clientIp) continue;
    }
    used += (Number(r.promptTokens) || 0) + (Number(r.completionTokens) || 0);
  }
  return used;
}

// Total USD spend a raw key value burned inside the rolling window.
export async function getKeyCostInWindow(rawKey, windowHours, since, absolute) {
  if (!rawKey) return 0;
  const lifetime = absolute === true || Number(windowHours) === 0;
  const windowCutoff = lifetime ? 0 : Date.now() - Number(windowHours) * 3600 * 1000;
  const sinceMs = since ? Date.parse(since) : NaN;
  const cutoff = new Date(Math.max(windowCutoff, Number.isNaN(sinceMs) ? 0 : sinceMs)).toISOString();
  const db = await getAdapter();
  if (!isHashedApiKey(rawKey)) {
    const row = db.get(
      `SELECT COALESCE(SUM(COALESCE(cost, 0)), 0) AS spent
       FROM usageHistory WHERE apiKey = ? AND timestamp >= ?`,
      [rawKey, cutoff]
    );
    return Number(row?.spent) || 0;
  }
  const rows = db.all(
    `SELECT apiKey, cost FROM usageHistory WHERE timestamp >= ?`,
    [cutoff]
  );
  let spent = 0;
  for (const r of rows) {
    if (!r.apiKey || typeof r.apiKey !== "string") continue;
    if (r.apiKey === rawKey || hashApiKey(r.apiKey) === rawKey) spent += Number(r.cost) || 0;
  }
  return spent;
}

// Requests recorded today (UTC calendar day, same boundary as the daily
// spend cap) for one key, from usageHistory — durable across restarts,
// unlike the in-memory rate limiter whose windows reset on deploy.
export async function getKeyRequestsToday(rawKey) {
  if (!rawKey) return 0;
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const db = await getAdapter();
  if (!isHashedApiKey(rawKey)) {
    const row = db.get(
      `SELECT COUNT(*) AS n FROM usageHistory WHERE apiKey = ? AND timestamp >= ?`,
      [rawKey, dayStart.toISOString()]
    );
    return Number(row?.n) || 0;
  }
  const rows = db.all(
    `SELECT apiKey FROM usageHistory WHERE timestamp >= ?`,
    [dayStart.toISOString()]
  );
  let n = 0;
  for (const r of rows) {
    if (r.apiKey === rawKey || (typeof r.apiKey === "string" && hashApiKey(r.apiKey) === rawKey)) n++;
  }
  return n;
}

// Batch usage for the keys list (audit: GET /api/keys N+1). One scan of
// usageHistory from the earliest needed cutoff aggregates EVERY key at
// once, instead of getKeyUsageInWindow/getDailySpend per key (each a full
// window scan for hashed keys). Results are identical to the per-key
// helpers: quotaUsed (quota window/resetAt), tpmUsed (last minute, only
// when a TPM limit exists), dailySpentUsd (UTC day, only when capped),
// plus lastUsedAt/lastIp from each key's newest row (IP rides in
// meta.clientIp; null when absent). Entries: [{ id, rawKey, quota,
// limits, dailyCapUsd }] → Map id → { quotaUsed, tpmUsed, dailySpentUsd,
// lastUsedAt, lastIp }.
export async function getKeysUsageBatch(entries) {
  const out = new Map();
  const now = Date.now();
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const prepared = [];
  let earliest = Infinity;
  for (const e of entries || []) {
    if (!e?.id) continue;
    const rec = { quotaUsed: 0, tpmUsed: 0, dailySpentUsd: 0, requestsToday: 0, lastUsedAt: null, lastIp: null };
    out.set(e.id, rec);
    if (!e.rawKey) continue;
    let quotaCutoff = null;
    if (e.quota) {
      const lifetime = e.quota.absolute === true || Number(e.quota.windowHours) === 0;
      const windowCutoff = lifetime ? 0 : now - Number(e.quota.windowHours) * 3600 * 1000;
      const sinceMs = e.quota.resetAt ? Date.parse(e.quota.resetAt) : NaN;
      quotaCutoff = Math.max(windowCutoff, Number.isNaN(sinceMs) ? 0 : sinceMs);
    }
    const tpmCutoff = e.limits?.tpm ? now - 60 * 1000 : null;
    const dailyCutoff = e.dailyCapUsd ? dayStart.getTime() : null;
    for (const c of [quotaCutoff, tpmCutoff, dailyCutoff, dayStart.getTime()]) {
      if (c !== null) earliest = Math.min(earliest, c);
    }
    prepared.push({ id: e.id, rawKey: e.rawKey, rec, quotaCutoff, tpmCutoff, dailyCutoff });
  }
  if (!prepared.length) return out;
  const db = await getAdapter();
  // Match presented-key rows to entries: plaintext rows hash to the stored
  // value; legacy rows may store the value verbatim. Cache per distinct
  // apiKey so hashing runs once per distinct key, not per row.
  const byStored = new Map(prepared.map((p) => [p.rawKey, p]));
  const matchCache = new Map();
  const match = (apiKey) => {
    if (!apiKey || typeof apiKey !== "string") return null;
    if (!matchCache.has(apiKey)) {
      matchCache.set(apiKey, byStored.get(apiKey) || byStored.get(hashApiKey(apiKey)) || null);
    }
    return matchCache.get(apiKey);
  };
  if (earliest !== Infinity) {
    const rows = db.all(
      `SELECT apiKey, timestamp, promptTokens, completionTokens, cost
       FROM usageHistory WHERE timestamp >= ?`,
      [new Date(earliest).toISOString()]
    );
    for (const r of rows) {
      const p = match(r.apiKey);
      if (!p) continue;
      const ts = Date.parse(r.timestamp);
      if (Number.isNaN(ts)) continue;
      const tokens = (Number(r.promptTokens) || 0) + (Number(r.completionTokens) || 0);
      if (p.quotaCutoff !== null && ts >= p.quotaCutoff) p.rec.quotaUsed += tokens;
      if (p.tpmCutoff !== null && ts >= p.tpmCutoff) p.rec.tpmUsed += tokens;
      if (p.dailyCutoff !== null && ts >= p.dailyCutoff) p.rec.dailySpentUsd += Number(r.cost) || 0;
      if (ts >= dayStart.getTime()) p.rec.requestsToday += 1;
    }
  }
  // Newest row per distinct presented key (id is autoincrement ≈ chrono).
  const lastRows = db.all(
    `SELECT apiKey, timestamp, meta FROM usageHistory
     WHERE id IN (SELECT MAX(id) FROM usageHistory GROUP BY apiKey)`
  );
  for (const r of lastRows) {
    const p = match(r.apiKey);
    if (!p) continue;
    if (!p.rec.lastUsedAt || r.timestamp > p.rec.lastUsedAt) {
      p.rec.lastUsedAt = r.timestamp;
      try { p.rec.lastIp = JSON.parse(r.meta || "{}")?.clientIp || null; }
      catch { p.rec.lastIp = null; }
    }
  }
  return out;
}

// Move a key's quota baseline to now (manual reset). Usage history is
// kept; the counter restarts from resetAt. Returns the saved quota.
export async function resetKeyQuota(keyId) {
  const quota = await getKeyQuota(keyId);
  if (!quota) return null;
  return setKeyQuota(keyId, { ...quota, resetAt: new Date().toISOString() });
}

// Decision used by the chat handler; never throws.
export async function checkKeyQuota(keyId, rawKey) {
  try {
    const quota = await getKeyQuota(keyId);
    if (!quota || !quota.enabled) return { blocked: false };
    const used = await getKeyUsageInWindow(rawKey, quota.windowHours, quota.resetAt, quota.absolute);
    if (used >= quota.limit) return { blocked: true, quota, used };
    if (quota.costLimit) {
      const costUsed = await getKeyCostInWindow(rawKey, quota.windowHours, quota.resetAt, quota.absolute);
      if (costUsed >= quota.costLimit) {
        return { blocked: true, costBlocked: true, quota, used, costUsed };
      }
      return { blocked: false, quota, used, costUsed };
    }
    return { blocked: false, quota, used };
  } catch {
    return { blocked: false };
  }
}
