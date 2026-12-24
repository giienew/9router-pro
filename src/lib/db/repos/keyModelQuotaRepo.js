// Per-model token quotas for one API key (9Router Pro).
// Example: gemini = 1,000,000 tokens/24h and savant = 500,000/24h on
// the same buyer key. A bare pattern matches as a substring of the
// model id (gemini -> gemini-..., savant -> subq-savant-...);
// provider/model is exact, and * is a glob. Enforcement is in the chat
// handler after provider/model resolution, so a combo member that is
// over its model quota returns 429 and combo failover tries the next.
import { makeKv } from "../helpers/kvStore.js";
import { getAdapter } from "../driver.js";
import { hashApiKey, isHashedApiKey } from "@/shared/utils/apiKey.js";
import { QUOTA_WINDOWS } from "./keyQuotaRepo.js";

const kv = makeKv("keyModelQuotas");
export const MAX_MODEL_QUOTAS_PER_KEY = 50;

export function cleanKeyModelQuotas(raw) {
  const items = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : null;
  if (!items) return null;
  const out = [];
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const model = String(item.model || "").trim().slice(0, 200);
    const limit = Math.floor(Number(item.limit));
    if (!model || !Number.isFinite(limit) || limit <= 0) continue;
    const key = model.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const row = {
      model,
      limit: Math.min(limit, 2_000_000_000_000),
      windowHours: QUOTA_WINDOWS.includes(Number(item.windowHours)) ? Number(item.windowHours) : 24,
      enabled: item.enabled !== false,
    };
    if (typeof item.resetAt === "string" && !Number.isNaN(Date.parse(item.resetAt))) row.resetAt = item.resetAt;
    out.push(row);
    if (out.length >= MAX_MODEL_QUOTAS_PER_KEY) break;
  }
  return out.length ? out : null;
}

export function matchModelQuotaPattern(pattern, provider, model, requestedModel = null) {
  const p = String(pattern || "").trim().toLowerCase();
  if (!p) return false;
  const bare = String(model || "").toLowerCase();
  const full = provider ? `${String(provider).toLowerCase()}/${bare}` : bare;
  const requested = String(requestedModel || "").toLowerCase();
  const candidates = [full, bare, requested].filter(Boolean);
  if (p.includes("*")) {
    const rx = new RegExp(`^${p.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
    return candidates.some((c) => rx.test(c));
  }
  if (p.includes("/")) return candidates.some((c) => c === p);
  return candidates.some((c) => c === p || c.includes(p));
}

export async function getKeyModelQuotas(keyId) {
  if (!keyId) return null;
  return cleanKeyModelQuotas(await kv.get(keyId));
}
export async function getAllKeyModelQuotas() {
  const all = (await kv.getAll?.()) || {};
  const out = {};
  for (const [id, raw] of Object.entries(all)) {
    const q = cleanKeyModelQuotas(raw);
    if (q) out[id] = q;
  }
  return out;
}
export async function setKeyModelQuotas(keyId, quotas) {
  const clean = cleanKeyModelQuotas(quotas);
  if (!clean) { await kv.remove(keyId); return null; }
  await kv.set(keyId, clean);
  return clean;
}
export async function deleteKeyModelQuotas(keyId) { await kv.remove(keyId); }

function cutoffMs(quota) {
  const windowCutoff = Number(quota.windowHours) === 0 ? 0 : Date.now() - Number(quota.windowHours) * 3600 * 1000;
  const since = quota.resetAt ? Date.parse(quota.resetAt) : NaN;
  return Math.max(windowCutoff, Number.isNaN(since) ? 0 : since);
}

// Attach used tokens to each quota. Stored hashed keys scan the window
// and hash-match presented keys, same as keyQuotaRepo.
export async function getKeyModelQuotaUsage(rawKey, quotas) {
  const clean = cleanKeyModelQuotas(quotas) || [];
  if (!rawKey || !clean.length) return clean.map((q) => ({ ...q, used: 0 }));
  const earliest = Math.min(...clean.map(cutoffMs));
  const db = await getAdapter();
  const rows = isHashedApiKey(rawKey)
    ? db.all(`SELECT apiKey, provider, model, promptTokens, completionTokens, timestamp FROM usageHistory WHERE timestamp >= ?`, [new Date(earliest).toISOString()])
    : db.all(`SELECT apiKey, provider, model, promptTokens, completionTokens, timestamp FROM usageHistory WHERE apiKey = ? AND timestamp >= ?`, [rawKey, new Date(earliest).toISOString()]);
  return clean.map((q) => {
    const cutoff = cutoffMs(q);
    let used = 0;
    for (const r of rows) {
      if (Date.parse(r.timestamp) < cutoff) continue;
      if (r.apiKey !== rawKey && !(typeof r.apiKey === "string" && hashApiKey(r.apiKey) === rawKey)) continue;
      if (!matchModelQuotaPattern(q.model, r.provider, r.model)) continue;
      used += (Number(r.promptTokens) || 0) + (Number(r.completionTokens) || 0);
    }
    return { ...q, used };
  });
}

export async function checkKeyModelQuota(keyId, rawKey, provider, model, requestedModel = null) {
  try {
    const quotas = await getKeyModelQuotas(keyId);
    if (!quotas) return { blocked: false };
    const matching = quotas.filter((q) => q.enabled && matchModelQuotaPattern(q.model, provider, model, requestedModel));
    if (!matching.length) return { blocked: false };
    const withUsage = await getKeyModelQuotaUsage(rawKey, matching);
    const over = withUsage.find((q) => q.used >= q.limit);
    return over ? { blocked: true, quota: over, used: over.used } : { blocked: false, quotas: withUsage };
  } catch {
    return { blocked: false };
  }
}
