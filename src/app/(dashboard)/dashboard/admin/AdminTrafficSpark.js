"use client";

// Admin traffic sparkline, split out so recharts (~384KB) only loads when
// the Admin traffic tab actually renders a chart.
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const fmtCompact = (n) => {
  const v = Number(n) || 0;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
};

export default function TrafficSpark({ series, loadFailed = false }) {
  const hasData = (series || []).some((d) => (d.requests || 0) > 0);
  if (!series || !hasData) {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-text-muted">
        {loadFailed ? "Couldn't load request traffic." : "No requests yet."}
      </div>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={110}>
      <AreaChart data={series} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="adminReq" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#8B5CF6" stopOpacity={0.38} />
            <stop offset="95%" stopColor="#8B5CF6" stopOpacity={0} />
          </linearGradient>
        </defs>
        <XAxis dataKey="label" tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={24} />
        <YAxis tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }} tickLine={false} axisLine={false} width={40} allowDecimals={false} tickFormatter={fmtCompact} />
        <Tooltip contentStyle={{ backgroundColor: "var(--color-bg)", border: "none", borderRadius: "8px", fontSize: "12px" }} />
        <Area type="monotone" dataKey="requests" stroke="#8B5CF6" strokeWidth={2} fill="url(#adminReq)" dot={false} activeDot={{ r: 3 }} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
