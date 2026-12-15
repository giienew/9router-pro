"use client";

import { useState, useEffect, useCallback } from "react";
import PropTypes from "prop-types";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import Card from "@/shared/components/Card";
import { fmtCompact, fmtCost, fmtCostAxis } from "./format";
import { fmtCompactTokens } from "./tokenDisplay";

const VIEW_MODES = [
  { value: "tokens", label: "Tokens" },
  { value: "requests", label: "Requests" },
  { value: "cost", label: "Cost (est.)" },
];

const VIEW_CONFIG = {
  tokens:   { dataKey: "tokens",   color: "#8B5CF6", gradId: "gradTokens",   formatter: fmtCompactTokens,   label: "Tokens" },
  requests: { dataKey: "requests", color: "#14b8a6", gradId: "gradRequests", formatter: fmtCompact, label: "Requests" },
  cost:     { dataKey: "cost",     color: "#f59e0b", gradId: "gradCost",     formatter: fmtCost,     axisFormatter: fmtCostAxis, label: "Cost (est.)" },
};

// `buckets` + `bucketsState` let a parent that already fetched
// /api/usage/chart for this period (UsageStats sparklines) hand the rows
// over instead of this chart fetching the same endpoint a second time.
// bucketsState: "loading" | "ready" | "error" (parent-owned), or omitted
// for standalone use, where this chart fetches itself.
export default function UsageChart({ period = "7d", buckets = null, bucketsState = null, onRetryBuckets = null }) {
  const parentOwned = bucketsState !== null;
  const [fetched, setFetched] = useState([]);
  const [loading, setLoading] = useState(!parentOwned);
  const [error, setError] = useState("");
  const [viewMode, setViewMode] = useState("tokens");
  const data = parentOwned ? (buckets || []) : fetched;
  const showLoading = parentOwned ? bucketsState === "loading" : loading;
  const showError = parentOwned
    ? (bucketsState === "error" ? "Couldn't load the chart for this period." : "")
    : error;

  const fetchData = useCallback(async (signal) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/usage/chart?period=${period}`, { signal });
      if (!res.ok) throw new Error(`Chart request failed (${res.status})`);
      const json = await res.json();
      if (!Array.isArray(json)) throw new Error("Chart data was not a list");
      setFetched(json);
      setError("");
    } catch (e) {
      if (e?.name === "AbortError") return;
      setError("Couldn't load the chart for this period.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    if (parentOwned) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    return () => controller.abort();
  }, [fetchData, parentOwned]);

  const cfg = VIEW_CONFIG[viewMode];
  const hasData = data.some((d) => (d[cfg.dataKey] || 0) > 0);

  return (
    <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
      <div
        className="grid w-full items-center gap-1 rounded-full lg-inset p-1 sm:w-auto sm:self-start"
        style={{ gridTemplateColumns: `repeat(${VIEW_MODES.length}, minmax(0, 1fr))` }}
      >
        {VIEW_MODES.map((m) => (
          <button
            key={m.value}
            type="button"
            aria-pressed={viewMode === m.value}
            onClick={() => setViewMode(m.value)}
            className={`px-3 py-1 rounded-full text-sm font-medium transition-colors ${viewMode === m.value ? "bg-[#e56a4a] text-white shadow-sm" : "text-text-muted hover:text-text-main hover:bg-surface-2"}`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {showLoading ? (
        <div className="h-48 flex items-center justify-center text-text-muted text-sm">Loading...</div>
      ) : showError ? (
        <div className="h-48 flex flex-col items-center justify-center gap-2 text-center text-sm">
          <span className="text-red-500">{showError}</span>
          <button type="button" onClick={() => (parentOwned ? onRetryBuckets?.() : fetchData())} className="text-xs font-medium text-primary hover:underline">
            Retry
          </button>
        </div>
      ) : !hasData ? (
        <div className="h-48 flex flex-col items-center justify-center gap-2 text-center text-text-muted text-sm">
          <span>No data for this period</span>
          <a href="/dashboard/endpoint" className="text-xs font-medium text-primary hover:underline">
            Create a key and send your first request →
          </a>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={220}>
          <AreaChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="gradTokens" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#8B5CF6" stopOpacity={0.38} />
                <stop offset="95%" stopColor="#8B5CF6" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="gradRequests" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#14b8a6" stopOpacity={0.38} />
                <stop offset="95%" stopColor="#14b8a6" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="gradCost" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.38} />
                <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
              </linearGradient>
            </defs>
            <XAxis
              dataKey="label"
              tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }}
              tickLine={false}
              axisLine={false}
              interval="preserveStartEnd"
              minTickGap={24}
            />
            <YAxis
              tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={cfg.axisFormatter || cfg.formatter}
              width={50}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: "var(--color-bg)",
                border: "none",
                borderRadius: "8px",
                fontSize: "12px",
                color: "var(--color-text-main)",
              }}
              formatter={(value) => [cfg.formatter(value), cfg.label]}
            />
            <Area
              type="monotone"
              dataKey={cfg.dataKey}
              stroke={cfg.color}
              strokeWidth={2}
              fill={`url(#${cfg.gradId})`}
              dot={false}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </Card>
  );
}

UsageChart.propTypes = {
  period: PropTypes.string,
  buckets: PropTypes.array,
  bucketsState: PropTypes.string,
  onRetryBuckets: PropTypes.func,
};
