/**
 * Generic per-API-key quota for OpenAI-compatible aggregators.
 *
 * These gateways have no shared quota contract, so the registry declares
 * the verified usage URL(s) per provider (transport.usage.urls) and this
 * handler normalizes the common payload shapes:
 *   - Malibu daily window (daily_tokens_used/limit/remaining)
 *   - New API token quota (data.total_granted/total_used/total_available)
 *   - OpenAI-style billing (hard_limit_usd + total_usage in cents)
 *   - balance / credits / quota / remaining numeric fields
 * Providers with no usage URL (or an unrecognized payload) return an
 * honest unsupported message instead of invented numbers.
 */
import { U, fetchWithTimeout, parseResetTime, toFiniteNumber } from "./shared.js";

function num(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = toFiniteNumber(value, NaN);
  return Number.isFinite(n) ? n : null;
}

function quota(label, { used = null, total = null, remaining = null, resetAt = null, unit = null, currency = null }) {
  if (used === null && total === null && remaining === null) return null;
  if (remaining === null && total !== null && used !== null) remaining = Math.max(0, total - used);
  if (used === null && total !== null && remaining !== null) used = Math.max(0, total - remaining);
  if (total === null && used !== null && remaining !== null) total = used + remaining;
  const remainingPercentage = total > 0 && remaining !== null
    ? Math.max(0, Math.min(100, (remaining / total) * 100))
    : null;
  return {
    [label]: {
      used: used ?? 0,
      total: total ?? 0,
      remaining: remaining ?? 0,
      remainingPercentage,
      resetAt: resetAt ? parseResetTime(resetAt) : null,
      unlimited: false,
      ...(unit ? { unit } : {}),
      ...(currency ? { currency, isCreditBalance: true } : {}),
    },
  };
}

function mergeQuotas(...parts) {
  const out = {};
  for (const part of parts) if (part) Object.assign(out, part);
  return Object.keys(out).length ? out : null;
}

// Depth-limited search for the first object carrying any of `keys`.
function findObject(value, keys, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return null;
  if (keys.some((k) => num(value[k]) !== null)) return value;
  for (const entry of Object.values(value)) {
    const hit = findObject(entry, keys, depth + 1);
    if (hit) return hit;
  }
  return null;
}

export function parseOpenAICompatibleQuota(payload) {
  if (!payload || typeof payload !== "object") return null;
  const root = payload.data && typeof payload.data === "object" ? payload.data : payload;

  // Malibu: daily free-token window (+ optional prepaid balance object).
  const daily = findObject(payload, ["daily_tokens_limit", "daily_tokens_remaining"]);
  if (daily) {
    const balance = findObject(payload, ["available_balance", "balance_usd", "available_usd"]);
    const quotas = mergeQuotas(
      quota("Daily tokens", {
        used: num(daily.daily_tokens_used),
        total: num(daily.daily_tokens_limit),
        remaining: num(daily.daily_tokens_remaining),
        resetAt: daily.reset_at || daily.resets_at || daily.resetAt,
        unit: "tokens",
      }),
      balance ? quota("Balance", {
        remaining: num(balance.available_balance ?? balance.balance_usd ?? balance.available_usd),
        used: num(balance.spent_balance ?? balance.spent_usd),
        currency: "USD",
      }) : null,
    );
    if (quotas) return { plan: "API Key", quotas };
  }

  // New API: /api/usage/token/ (quota units; 500000 = $1 when USD-shaped,
  // but many bansos deployments count raw tokens — keep the unit neutral).
  if (num(root.total_granted) !== null || num(root.total_available) !== null) {
    if (root.unlimited_quota === true) {
      return {
        plan: "API Key",
        quotas: { Quota: { used: num(root.total_used) ?? 0, total: 0, remaining: 0, remainingPercentage: 100, resetAt: null, unlimited: true } },
      };
    }
    const quotas = quota("Quota", {
      used: num(root.total_used),
      total: num(root.total_granted),
      remaining: num(root.total_available),
      resetAt: root.expires_at || root.expire_time,
    });
    if (quotas) return { plan: "API Key", quotas };
  }

  // OpenAI-style billing subscription/usage pair.
  const billing = findObject(payload, ["hard_limit_usd", "system_hard_limit_usd"]);
  if (billing) {
    const total = num(billing.hard_limit_usd ?? billing.system_hard_limit_usd);
    const usageCents = num(findObject(payload, ["total_usage"])?.total_usage);
    const used = usageCents !== null ? usageCents / 100 : null;
    const quotas = quota("Billing", { used, total, currency: "USD" });
    if (quotas) return { plan: billing.plan?.title || "API Key", quotas };
  }

  // Generic token/request quota windows.
  const windowObj = findObject(payload, [
    "tokens_limit", "token_limit", "quota_limit", "total_quota",
    "requests_limit", "request_limit", "limit_tokens",
  ]);
  if (windowObj) {
    const total = num(windowObj.tokens_limit ?? windowObj.token_limit ?? windowObj.quota_limit ?? windowObj.total_quota ?? windowObj.requests_limit ?? windowObj.request_limit ?? windowObj.limit_tokens);
    const used = num(windowObj.tokens_used ?? windowObj.token_used ?? windowObj.quota_used ?? windowObj.used_quota ?? windowObj.requests_used ?? windowObj.request_used ?? windowObj.used_tokens ?? windowObj.used);
    const remaining = num(windowObj.tokens_remaining ?? windowObj.token_remaining ?? windowObj.quota_remaining ?? windowObj.remaining_quota ?? windowObj.requests_remaining ?? windowObj.remaining_tokens ?? windowObj.remaining);
    const quotas = quota("Quota", {
      used, total, remaining,
      resetAt: windowObj.reset_at || windowObj.resets_at || windowObj.resetAt || windowObj.expires_at,
    });
    if (quotas) return { plan: "API Key", quotas };
  }

  // Balance-only payloads (credits / remaining balance).
  const balanceObj = findObject(payload, [
    "balance", "available_balance", "remaining_balance", "credits_remaining",
    "remaining_credits", "credit_balance", "remaining_tokens", "token_balance",
    "quota_remaining", "remaining_quota",
  ]);
  if (balanceObj) {
    const remaining = num(
      balanceObj.available_balance ?? balanceObj.remaining_balance ??
      balanceObj.credits_remaining ?? balanceObj.remaining_credits ??
      balanceObj.credit_balance ?? balanceObj.remaining_tokens ??
      balanceObj.token_balance ?? balanceObj.quota_remaining ??
      balanceObj.remaining_quota ?? balanceObj.balance,
    );
    const used = num(balanceObj.used ?? balanceObj.spent ?? balanceObj.total_used ?? balanceObj.used_quota);
    const total = num(balanceObj.total ?? balanceObj.total_granted ?? balanceObj.quota ?? balanceObj.limit);
    const isMoney = /usd|dollar|\$/.test(JSON.stringify(Object.keys(balanceObj)).toLowerCase())
      || balanceObj.currency === "USD";
    const quotas = quota(isMoney ? "Balance" : "Quota", {
      used, total, remaining,
      resetAt: balanceObj.reset_at || balanceObj.resets_at || balanceObj.expires_at,
      ...(isMoney ? { currency: "USD" } : {}),
    });
    if (quotas) return { plan: "API Key", quotas };
  }

  return null;
}

export async function getOpenAICompatibleUsage(apiKey, provider, proxyOptions = null) {
  const usage = U(provider);
  const urls = usage.urls || (usage.url ? [usage.url] : []);
  if (!urls.length) {
    return { message: "Provider ini belum menyediakan API kuota untuk API key. Cek sisa kuota di dashboard provider." };
  }
  if (!apiKey) return { message: "API key tidak tersedia untuk cek kuota." };

  let authFailed = false;
  for (const url of urls) {
    try {
      const res = await fetchWithTimeout(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
      }, 8000, proxyOptions);
      if (res.status === 401 || res.status === 403) { authFailed = true; continue; }
      if (!res.ok) continue;
      const payload = await res.json().catch(() => null);
      const parsed = parseOpenAICompatibleQuota(payload);
      if (parsed) return parsed;
    } catch {
      // Try the next declared usage URL.
    }
  }
  if (authFailed) return { message: "API key ditolak provider saat cek kuota (401/403)." };
  return { message: "Kuota per API key belum bisa dibaca dari provider ini. Cek sisa kuota di dashboard provider." };
}
