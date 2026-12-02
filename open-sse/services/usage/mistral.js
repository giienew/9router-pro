/**
 * Mistral usage — GET https://api.mistral.ai/v1/billing/subscription
 * and GET https://api.mistral.ai/v1/billing/budget
 * Auth: Bearer <apiKey> (Vibe Code key minted by OAuth, or a plain API key)
 *
 * Billing shapes (from Mistral's own console flow; the endpoints require
 * auth, so field names are taken from the community Vibe integration and
 * treated as untrusted here — every field is validated before use and a
 * missing/unknown shape degrades to a message instead of a crash):
 *   subscription: { plan_name, payg_enabled, vibe_payg_enabled }
 *   budget: { vibe_budget, api_budget } where each meter is
 *     { usage_percentage, initial_budget, currency, reset_at, payg_enabled }
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { parseResetTime, toFiniteNumber, U } from "./shared.js";

const { subscriptionUrl, budgetUrl } = U("mistral");

function parsePercent(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

// One billing meter -> one quota row, or null when the meter carries no
// usable percentage. Amounts stay in the meter's own currency; the UI
// renders "used / total CUR" with a percent bar. Never set an absolute
// `remaining`: the quota table treats it as a 0-100 percent.
function meterToRow(budget) {
  if (!budget || typeof budget !== "object") return null;
  const percent = parsePercent(budget.usage_percentage);
  if (percent === null) return null;
  const usedPercent = Math.max(0, Math.min(100, percent));
  const total = toFiniteNumber(budget.initial_budget, null);
  const currency =
    typeof budget.currency === "string" && budget.currency.trim()
      ? budget.currency.trim().toUpperCase()
      : undefined;
  if (total !== null && total > 0) {
    return {
      used: Math.round(((usedPercent / 100) * total) * 100) / 100,
      total,
      remainingPercentage: Math.round((100 - usedPercent) * 100) / 100,
      resetAt: parseResetTime(budget.reset_at),
      ...(currency ? { unit: currency, currency } : {}),
    };
  }
  // No usable budget total: fall back to a pure percent scale.
  return {
    used: usedPercent,
    total: 100,
    remainingPercentage: Math.round((100 - usedPercent) * 100) / 100,
    resetAt: parseResetTime(budget.reset_at),
    ...(currency ? { unit: currency, currency } : {}),
  };
}

async function readJson(url, apiKey, proxyOptions) {
  try {
    const response = await proxyAwareFetch(
      url,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
      },
      proxyOptions,
    );
    if (!response.ok) return { error: `HTTP ${response.status}`, status: response.status };
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== "object") return { error: "invalid JSON" };
    return { data };
  } catch (error) {
    return { error: error?.message || String(error) };
  }
}

export async function getMistralUsage(apiKey = null, proxyOptions = null) {
  if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
    return {
      message: "Mistral API key not available. Add a key or sign in to view usage.",
    };
  }
  if (!subscriptionUrl || !budgetUrl) {
    return { message: "Mistral billing endpoints are not configured." };
  }

  const key = apiKey.trim();
  const [subscription, budget] = await Promise.all([
    readJson(subscriptionUrl, key, proxyOptions),
    readJson(budgetUrl, key, proxyOptions),
  ]);

  if (subscription.status === 401 || budget.status === 401) {
    return {
      message: "Mistral authentication failed. Check the API key or sign in again.",
    };
  }
  if (subscription.error && budget.error) {
    return {
      message: `Mistral billing API error (${subscription.error}).`,
    };
  }

  const plan =
    typeof subscription.data?.plan_name === "string" && subscription.data.plan_name.trim()
      ? subscription.data.plan_name.trim()
      : undefined;

  const quotas = {};
  const vibeRow = meterToRow(budget.data?.vibe_budget);
  if (vibeRow) quotas.Vibe = vibeRow;
  const apiRow = meterToRow(budget.data?.api_budget);
  if (apiRow) quotas["Studio/API"] = apiRow;

  if (Object.keys(quotas).length === 0) {
    return {
      ...(plan ? { plan } : {}),
      message:
        budget.error
          ? `Mistral billing API error (${budget.error}).`
          : "Mistral budget response did not contain valid quota data.",
    };
  }

  return { ...(plan ? { plan } : {}), quotas };
}
