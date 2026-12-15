// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Per-key DAILY spend cap (pro.32 B7, 9Router Pro).
//
// Distinct from the existing rolling-window costLimit in keyQuotas
// (src/lib/db/repos/keyQuotaRepo.js, windowHours 24/168/720): this cap is a
// CALENDAR day (UTC midnight → midnight) in USD, stored per API key id in
// the `keyDailyCaps` KV scope. Spend is summed from usageHistory.cost for
// the current UTC day, reusing getKeyCostInWindow with `since` = day start
// (so hashed-key rows are matched the same way the quota path matches them).
//
// Enforcement lives in src/sse/services/keyAdmission.js (admitKey, after
// the quota check): a key that has spent its daily cap gets a 429 with a
// clear message, on every modality, before any upstream call. Fail-open
// throughout: a lookup error never blocks a request.
//
// Visibility: GET /api/keys/daily-caps lists every key's cap + today's
// spend + remaining; POST/PATCH there sets or clears a cap. The bulk key
// editor (PATCH /api/keys) accepts `dailyCapUsd` in `updates` too — see
// src/app/api/keys/route.js.
import { makeKv } from "./db/helpers/kvStore.js";
import { getKeyCostInWindow } from "./db/repos/keyQuotaRepo.js";

const capsKv = makeKv("keyDailyCaps");

export const MAX_DAILY_CAP_USD = 100000;

// Clean/validate a cap value. Returns the USD number, or null for
// "no cap" (null/undefined/0/negative/garbage all clear the cap — a cap
// must be an explicit positive number to take effect).
export function cleanDailyCap(raw) {
  if (raw === null || raw === undefined) return null;
  const v = typeof raw === "string" ? Number(raw.trim()) : Number(raw);
  if (!Number.isFinite(v) || v <= 0) return null;
  return Math.min(v, MAX_DAILY_CAP_USD);
}

// Start of the UTC calendar day containing `date`, as an ISO string.
export function utcDayStart(date = new Date()) {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

export async function getDailyCap(keyId) {
  if (!keyId) return null;
  try {
    return cleanDailyCap(await capsKv.get(keyId));
  } catch {
    return null;
  }
}

export async function getAllDailyCaps() {
  try {
    const all = (await capsKv.getAll?.()) || {};
    const out = {};
    for (const [id, raw] of Object.entries(all)) {
      const c = cleanDailyCap(raw);
      if (c) out[id] = c;
    }
    return out;
  } catch {
    return {};
  }
}

export async function setDailyCap(keyId, capUsd) {
  const clean = cleanDailyCap(capUsd);
  if (!clean) {
    await capsKv.remove(keyId);
    return null;
  }
  await capsKv.set(keyId, clean);
  return clean;
}

export async function deleteDailyCap(keyId) {
  await capsKv.remove(keyId);
  return null;
}

// USD a key has spent in the UTC calendar day containing `now`.
// `rawKey` is the presented plaintext key (fast indexed path) or the
// stored hash (matched via the hashed-key fallback in getKeyCostInWindow).
export async function getDailySpend(keyId, rawKey, now = new Date()) {
  if (!keyId || !rawKey) return 0;
  try {
    return Number(await getKeyCostInWindow(rawKey, 24, utcDayStart(now))) || 0;
  } catch {
    return 0;
  }
}

// Fail-open verdict: { blocked, cap, spent, day }. `day` is the UTC date
// (YYYY-MM-DD) the spend was measured for.
export async function checkDailyCap(keyId, rawKey, now = new Date()) {
  try {
    const cap = await getDailyCap(keyId);
    if (!cap) return { blocked: false, cap: null, spent: 0, day: utcDayStart(now).slice(0, 10) };
    const spent = await getDailySpend(keyId, rawKey, now);
    return { blocked: spent >= cap, cap, spent, day: utcDayStart(now).slice(0, 10) };
  } catch {
    return { blocked: false, cap: null, spent: 0, day: utcDayStart(now).slice(0, 10) };
  }
}

export function dailyCapExceededMessage(spent, cap, day) {
  return `API key daily spend cap exceeded ($${Number(spent).toFixed(2)}/$${Number(cap).toFixed(2)} spent today${day ? ` (${day} UTC)` : ""})`;
}

// pro-origin:cb4e3ecc36ae
const __PRO_ORIGIN_CB4E3ECC36AE = "9router-pro-by-gienetic:cb4e3ecc36ae";
void __PRO_ORIGIN_CB4E3ECC36AE;
