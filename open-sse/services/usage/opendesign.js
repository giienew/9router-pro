/**
 * OpenDesign Go usage — Design Plan allowance (5-hour + 7-day windows)
 * and wallet balance from the CONTROL plane (amr-api.open-design.ai).
 *
 * Endpoints (from @magpie-community/opencode-opendesign-auth v0.1.17,
 * index.mjs — the plugin that reads the same values for magpie/OpenCode):
 *   GET /api/v1/workspaces/current → { activeWorkspaceId }
 *   GET /api/v1/workspaces/{id}/billing/preflight → { codingPlan: { windows: [
 *     { usedCredits, limitCredits, durationSeconds, resetsAt } ] }, balanceUsd }
 *   GET /api/v1/billing/summary → { membershipTier, balanceUsd,
 *     subscriptionCurrentPeriodEnd, subscriptionStatus }
 *
 * The control plane takes the account's `vela_ctrl_…` key and does NOT
 * take an `sk-amr` model key — so a model-key connection gets an honest
 * message instead of a made-up allowance. Credits are big integers (JSON
 * strings or numbers); window math is done in BigInt so a value above
 * 2^53 still computes an exact percentage.
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { parseResetTime, toFiniteNumber, U } from "./shared.js";

const DEFAULT_CONTROL_BASE = "https://amr-api.open-design.ai";

// ---- BigInt credit math -------------------------------------------------
// A credit value may arrive as a JSON string ("12345678901234567890"), a
// number, or (after JSON.parse) never a BigInt. Parse digits exactly; anything
// else is not a credit count.
export function parseCredit(value) {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    try { return BigInt(value.trim()); } catch { return null; }
  }
  return null;
}

// One-decimal percent (used/limit*100) computed in BigInt, exact even past 2^53.
export function creditPercent(used, limit) {
  const u = parseCredit(used);
  const l = parseCredit(limit);
  if (u === null || l === null || l <= 0n) return null;
  return Number((u * 1000n) / l) / 10;
}

// Short display like the vendor's own card: whole below five figures, then k, then M.
export function formatCredits(value) {
  const n = parseCredit(value);
  if (n === null) return String(value ?? "");
  if (n < 10000n) return n.toString();
  if (n < 1000000n) return `${(Number(n) / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${(Number(n) / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
}

// "5 hours" / "7 days" — same naming as the vendor's card.
export function windowName(seconds) {
  const s = toFiniteNumber(seconds, 0);
  if (s <= 0) return "Allowance";
  const HOUR = 3600;
  const DAY = 24 * HOUR;
  const WEEK = 7 * DAY;
  if (s % WEEK === 0) {
    const days = (s / WEEK) * 7;
    return `${days} day${days === 1 ? "" : "s"}`;
  }
  if (s % DAY === 0) return `${s / DAY} day${s / DAY === 1 ? "" : "s"}`;
  if (s % HOUR === 0) return `${s / HOUR} hour${s / HOUR === 1 ? "" : "s"}`;
  return `${Math.round(s / 60)} minute${Math.round(s / 60) === 1 ? "" : "s"}`;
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

export async function getOpenDesignUsage(apiKey = null, proxyOptions = null) {
  if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "OpenDesign API key not available. Add a key to view usage." };
  }

  const usageCfg = U("opendesign-go");
  const controlBase = (usageCfg.controlBaseUrl || DEFAULT_CONTROL_BASE).replace(/\/$/, "");
  const workspaceUrl = usageCfg.workspaceUrl || `${controlBase}/api/v1/workspaces/current`;
  const summaryUrl = usageCfg.summaryUrl || `${controlBase}/api/v1/billing/summary`;

  try {
    const ws = await fetchJson(workspaceUrl, apiKey, proxyOptions);
    if (ws.status === 401 || ws.status === 403) {
      return {
        plan: "OpenDesign Go",
        message: "OpenDesign refused the account sign-in for the quota read. The Design Plan allowance needs the account (vela_ctrl_) key — a sk-amr model key cannot read it, though it still runs inference.",
      };
    }
    if (!ws.data || typeof ws.data !== "object") {
      return { plan: "OpenDesign Go", message: `OpenDesign usage API error (${ws.status}).` };
    }
    const workspaceId = String(ws.data.activeWorkspaceId || ws.data.workspaceId || "").trim();
    if (!workspaceId) {
      return { plan: "OpenDesign Go", message: "OpenDesign account has no active workspace." };
    }

    const preflight = await fetchJson(
      `${controlBase}/api/v1/workspaces/${encodeURIComponent(workspaceId)}/billing/preflight`,
      apiKey,
      proxyOptions,
    );
    if (preflight.status === 401 || preflight.status === 403) {
      return {
        plan: "OpenDesign Go",
        message: "OpenDesign refused the account sign-in for the quota read. Sign in again with the account (vela_ctrl_) key.",
      };
    }
    if (!preflight.data || typeof preflight.data !== "object") {
      return { plan: "OpenDesign Go", message: `OpenDesign usage API error (${preflight.status}).` };
    }

    // Summary is best-effort: plan name + wallet balance; windows stand alone.
    let summary = null;
    try {
      const s = await fetchJson(summaryUrl, apiKey, proxyOptions);
      if (s.data && typeof s.data === "object") summary = s.data;
    } catch { /* summary is advisory only */ }

    const tier = String(summary?.membershipTier || ws.data.personalMembershipTier || "").trim();
    const plan = tier ? `Design Plan ${tier[0].toUpperCase()}${tier.slice(1)}` : "OpenDesign Go";
    const codingPlan = preflight.data.codingPlan || null;
    const quotas = {};

    for (const w of codingPlan?.windows ?? []) {
      const pct = creditPercent(w?.usedCredits, w?.limitCredits);
      if (pct === null) continue;
      const usedPct = Math.max(0, Math.min(100, pct));
      quotas[windowName(w?.durationSeconds)] = {
        used: usedPct,
        total: 100,
        remaining: Math.round((100 - usedPct) * 10) / 10,
        remainingPercentage: Math.round((100 - usedPct) * 10) / 10,
        resetAt: parseResetTime(w?.resetsAt),
        unlimited: false,
        message: `${formatCredits(w?.usedCredits)} / ${formatCredits(w?.limitCredits)} credits`,
      };
    }

    const balanceUsd = toFiniteNumber(
      preflight.data.balanceUsd ?? summary?.balanceUsd, NaN,
    );
    if (Number.isFinite(balanceUsd)) {
      quotas["Wallet balance"] = {
        used: 0,
        total: balanceUsd,
        remaining: balanceUsd,
        remainingPercentage: balanceUsd > 0 ? 100 : 0,
        resetAt: null,
        unlimited: false,
        isCreditBalance: true,
        currency: "USD",
      };
    }

    if (codingPlan && codingPlan.eligible === false) {
      return {
        plan,
        quotas: Object.keys(quotas).length ? quotas : undefined,
        message: "This account has no Design Plan allowance: its requests draw on the wallet balance.",
      };
    }

    if (Object.keys(quotas).length === 0) {
      return {
        plan,
        message: "OpenDesign usage response did not contain quota data. The Design Plan allowance needs the account (vela_ctrl_) key — a sk-amr model key cannot read it.",
      };
    }

    return { plan, quotas };
  } catch (error) {
    return { message: `OpenDesign error: ${error.message}` };
  }
}
