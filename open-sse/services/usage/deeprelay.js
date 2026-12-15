/**
 * DeepRelay usage — GET https://api.deeprelay.ai/v1/billing/subscription
 * (monthly + weekly weighted-token pools, web searches, metered cost) and
 * GET https://api.deeprelay.ai/v1/billing/balance (wallet credit + live
 * burn rate). Auth: Bearer <apiKey>, needs the `billing:read` scope.
 * Shapes are the provider's own OpenAPI 3.1 spec
 * (https://api.deeprelay.ai/v1/openapi.json, read 2026-12-02):
 * Subscription{plan, quota, usage, current_period_end},
 * SubscriptionQuota{input_tokens_monthly, output_tokens_monthly,
 *   weekly_input_tokens, weekly_output_tokens, searches_monthly,
 *   max_usage_micro_cents},
 * SubscriptionUsage{weighted_input_tokens, weighted_output_tokens,
 *   weekly_weighted_input_tokens, weekly_weighted_output_tokens,
 *   searches, cost_micro_cents, period_end, week_resets_at},
 * Balance{balance_cents, balance_dollars, burn_cents_per_hour}.
 * Token figures are WEIGHTED tokens (usage factor applied). Quotas are
 * returned as 0–100 percent rows (opencode-go style) so the dashboard bar
 * is always right; the wallet balance is a credit row.
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { parseResetTime, toFiniteNumber, U } from "./shared.js";

const DEFAULT_SUBSCRIPTION_URL = "https://api.deeprelay.ai/v1/billing/subscription";
const DEFAULT_BALANCE_URL = "https://api.deeprelay.ai/v1/billing/balance";

function percentRow(used, total, resetAt) {
  const totalNum = toFiniteNumber(total, 0);
  if (totalNum <= 0) return null;
  const usedNum = Math.max(0, Math.min(totalNum, toFiniteNumber(used, 0)));
  const usedPct = Math.round((usedNum / totalNum) * 1000) / 10;
  return {
    used: usedPct,
    total: 100,
    remaining: Math.round((100 - usedPct) * 10) / 10,
    remainingPercentage: Math.round((100 - usedPct) * 10) / 10,
    resetAt: parseResetTime(resetAt),
    unlimited: false,
  };
}

async function fetchJson(url, apiKey, proxyOptions) {
  const response = await proxyAwareFetch(
    url,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey.trim()}`, Accept: "application/json" },
    },
    proxyOptions,
  );
  if (!response.ok) return { status: response.status, data: null };
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

export async function getDeeprelayUsage(apiKey = null, proxyOptions = null) {
  if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "DeepRelay API key not available. Add a key to view usage." };
  }

  const usageCfg = U("deeprelay");
  const subscriptionUrl = usageCfg.subscriptionUrl || DEFAULT_SUBSCRIPTION_URL;
  const balanceUrl = usageCfg.balanceUrl || DEFAULT_BALANCE_URL;

  try {
    const sub = await fetchJson(subscriptionUrl, apiKey, proxyOptions);
    if (sub.status === 401) {
      return { plan: "DeepRelay", message: "DeepRelay authentication failed. Check the API key." };
    }
    if (sub.status === 403) {
      return {
        plan: "DeepRelay",
        message: "DeepRelay refused the quota read (billing:read scope missing). The key can still run inference; only the usage display is refused.",
      };
    }
    if (!sub.data || typeof sub.data !== "object") {
      return { plan: "DeepRelay", message: `DeepRelay usage API error (${sub.status}).` };
    }

    const plan = sub.data.plan?.name ? `DeepRelay ${sub.data.plan.name}` : "DeepRelay";
    const quota = sub.data.quota || {};
    const usage = sub.data.usage || null;
    const quotas = {};

    if (usage) {
      const monthly = percentRow(usage.weighted_input_tokens, quota.input_tokens_monthly, usage.period_end || sub.data.current_period_end);
      if (monthly) quotas["Monthly input"] = monthly;
      const monthlyOut = percentRow(usage.weighted_output_tokens, quota.output_tokens_monthly, usage.period_end || sub.data.current_period_end);
      if (monthlyOut) quotas["Monthly output"] = monthlyOut;
      const weekly = percentRow(usage.weekly_weighted_input_tokens, quota.weekly_input_tokens, usage.week_resets_at);
      if (weekly) quotas["Weekly input"] = weekly;
      const weeklyOut = percentRow(usage.weekly_weighted_output_tokens, quota.weekly_output_tokens, usage.week_resets_at);
      if (weeklyOut) quotas["Weekly output"] = weeklyOut;
      const searches = percentRow(usage.searches, quota.searches_monthly, usage.period_end || sub.data.current_period_end);
      if (searches) quotas["Web searches"] = searches;
      const cost = percentRow(usage.cost_micro_cents, quota.max_usage_micro_cents, usage.period_end || sub.data.current_period_end);
      if (cost) quotas["Metered cost"] = cost;
    }

    // Wallet balance is best-effort: a subscription read that worked is
    // still shown when the balance read fails.
    let balanceNote = null;
    try {
      const bal = await fetchJson(balanceUrl, apiKey, proxyOptions);
      if (bal.data && typeof bal.data === "object") {
        const dollars = toFiniteNumber(bal.data.balance_dollars, NaN);
        if (Number.isFinite(dollars)) {
          const burn = bal.data.burn_cents_per_hour;
          if (burn === null || burn === undefined) balanceNote = "Burn rate unknown";
          else if (toFiniteNumber(burn, 0) > 0) balanceNote = `Burning $${(toFiniteNumber(burn, 0) / 100).toFixed(2)}/hour`;
          else balanceNote = "No live burn";
          quotas["Wallet balance"] = {
            used: 0,
            total: dollars,
            remaining: dollars,
            remainingPercentage: dollars > 0 ? 100 : 0,
            resetAt: null,
            unlimited: false,
            isCreditBalance: true,
            currency: "USD",
            message: balanceNote,
          };
        }
      }
    } catch { /* balance is advisory only */ }

    // Spend history (ori): best-effort extra, never delays/fails the rows above.
    try {
      const spend = await fetchJson("https://api.deeprelay.ai/v1/usage?bucket=day", apiKey, proxyOptions);
      const rows = Array.isArray(spend.data?.data) ? spend.data.data : [];
      if (rows.length) {
        const totalCents = rows.reduce((sum, row) => sum + toFiniteNumber(row?.cost_cents, 0), 0);
        quotas["Spend (30d)"] = {
          used: Math.round(totalCents) / 100,
          total: 0,
          remainingPercentage: 100,
          resetAt: null,
          unlimited: true,
          unit: "USD",
        };
      }
    } catch { /* spend history is advisory only */ }

    if (Object.keys(quotas).length === 0) {
      return {
        plan,
        message: usage
          ? "DeepRelay usage response did not contain valid quota data."
          : "No active DeepRelay subscription — plan-covered traffic is pay-as-you-go from the wallet balance.",
      };
    }

    return { plan, quotas };
  } catch (error) {
    return { message: `DeepRelay error: ${error.message}` };
  }
}

// Ori spelling; both names point at the merged handler above (subscription
// pools + wallet balance + spend history).
export const getDeepRelayUsage = getDeeprelayUsage;
