// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Shared number/date formatters for the Usage + Quota surfaces.
// One copy: OverviewCards, UsageTable, the charts, UsageStats,
// RequestDetailsTab and LatencyCard used to each carry their own variant
// (and they disagreed — e.g. 90s rendered "90.0s" in one card and
// "1m 30s" in the tab next to it).

const numberFormat = new Intl.NumberFormat();

/** Full grouped number: 1,234,567. Non-finite input renders 0. */
export function fmt(n) {
  const v = Number(n);
  return numberFormat.format(Number.isFinite(v) ? v : 0);
}

/** Compact axis/label number: 999, 1.2K, 3.4M, 5.6B. */
export function fmtCompact(n) {
  const v = Number(n) || 0;
  const abs = Math.abs(v);
  if (abs >= 1e12) return `${(v / 1e12).toFixed(1)}T`;
  if (abs >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

/** Estimated USD cost, 4 decimals (per-request costs are sub-cent). */
export function fmtCost(n) {
  const v = Number(n);
  return `$${(Number.isFinite(v) ? v : 0).toFixed(4)}`;
}

/** Axis variant of fmtCost: fewer decimals as the magnitude grows, so
 *  ticks don't all read $0.0000 (tiny) or $123.4567 (large). */
export function fmtCostAxis(n) {
  const v = Number(n) || 0;
  if (v === 0) return "$0";
  const abs = Math.abs(v);
  if (abs >= 100) return `$${v.toFixed(0)}`;
  if (abs >= 1) return `$${v.toFixed(2)}`;
  if (abs >= 0.01) return `$${v.toFixed(3)}`;
  return `$${v.toFixed(4)}`;
}

/** Latency: 850ms, 1.2s, 1m 30s. Null/undefined renders "—", never 0. */
export function fmtMs(n) {
  if (n === null || n === undefined) return "—";
  const v = Number(n) || 0;
  if (v < 1000) return `${Math.round(v)}ms`;
  if (v < 60000) return `${(v / 1000).toFixed(1)}s`;
  return `${Math.floor(v / 60000)}m ${String(Math.round((v % 60000) / 1000)).padStart(2, "0")}s`;
}

/** Relative "last used": Just now, 5m ago, 3h ago, then a date. */
export function fmtTime(iso) {
  if (!iso) return "Never";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "Never";
  const diffMins = Math.floor((Date.now() - t) / 60000);
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffMins < 1440) return `${Math.floor(diffMins / 60)}h ago`;
  return new Date(t).toLocaleDateString();
}

/** Absolute timestamp for tables/drawers; invalid input renders "—". */
export function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

// pro-origin:2e3cc61b1c96
const __PRO_ORIGIN_2E3CC61B1C96 = "9router-pro-by-gienetic:2e3cc61b1c96";
void __PRO_ORIGIN_2E3CC61B1C96;
