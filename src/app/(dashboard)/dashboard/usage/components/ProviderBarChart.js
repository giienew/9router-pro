"use client";

import { useState, useMemo } from "react";
import PropTypes from "prop-types";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import Card from "@/shared/components/Card";
import { fmtCompactTokens } from "./tokenDisplay";

const COLORS = ["#8b5cf6", "#a855f7", "#c026d3", "#e879f9", "#ec4899", "#3b82f6", "#06b6d4", "#14b8a6"];

export default function ProviderBarChart({ byProvider, providerNames = {} }) {
  const [viewMode, setViewMode] = useState("tokens");

  const chartData = useMemo(() => {
    if (!byProvider) return [];
    return Object.entries(byProvider)
      .map(([id, data]) => ({
        id,
        name: providerNames[id] || id,
        tokens: (data.promptTokens || 0) + (data.completionTokens || 0),
        requests: data.requests || 0,
      }))
      .filter((d) => d[viewMode] > 0)
      .sort((a, b) => b[viewMode] - a[viewMode])
      // Cap the bars: with dozens of providers every X label overlapped
      // into mush on a phone (interval="preserveStartEnd" minTickGap={8} forced all of them).
      .slice(0, 12);
  }, [byProvider, providerNames, viewMode]);

  const fmt = viewMode === "tokens" ? fmtCompactTokens : String;
  const label = viewMode === "tokens" ? "Tokens" : "Requests";

  return (
    <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-text-muted uppercase tracking-wide">By Provider</span>
        <div className="grid grid-cols-2 items-center gap-1 rounded-full lg-inset p-1">
          <button
            type="button"
            aria-pressed={viewMode === "tokens"}
            onClick={() => setViewMode("tokens")}
            className={`px-2.5 py-0.5 rounded-full text-xs font-medium transition-colors ${viewMode === "tokens" ? "bg-[#e56a4a] text-white shadow-sm" : "text-text-muted hover:text-text-main hover:bg-surface-2"}`}
          >
            Tokens
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "requests"}
            onClick={() => setViewMode("requests")}
            className={`px-2.5 py-0.5 rounded-full text-xs font-medium transition-colors ${viewMode === "requests" ? "bg-[#e56a4a] text-white shadow-sm" : "text-text-muted hover:text-text-main hover:bg-surface-2"}`}
          >
            Requests
          </button>
        </div>
      </div>

      {!chartData.length ? (
        <div className="h-44 flex flex-col items-center justify-center gap-2 text-center text-text-muted text-sm">
          <span>No provider usage yet</span>
          <a href="/dashboard/providers" className="text-xs font-medium text-primary hover:underline">
            Connect a provider, then send a request →
          </a>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={180}>
          <BarChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
            <XAxis
              dataKey="name"
              tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.6 }}
              tickLine={false}
              axisLine={false}
              interval="preserveStartEnd" minTickGap={8}
              tickFormatter={(v) => v.length > 10 ? v.slice(0, 10) + "…" : v}
            />
            <YAxis
              tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={fmt}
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
              formatter={(value) => [fmt(value), label]}
              labelFormatter={(_, payload) => {
                const d = payload?.[0]?.payload;
                return d && d.id !== d.name ? `${d.name} (${d.id})` : d?.name || "";
              }}
            />
            <Bar dataKey={viewMode} radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false}>
              {chartData.map((_, i) => (
                <Cell key={i} fill={COLORS[i % COLORS.length]} fillOpacity={0.85} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      )}
    </Card>
  );
}

ProviderBarChart.propTypes = {
  byProvider: PropTypes.object,
  providerNames: PropTypes.object,
};
