"use client";

import { memo, useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { FREE_PROVIDERS, AI_PROVIDERS, getProviderByAlias } from "@/shared/constants/providers";

// Keep providers without serviceKinds (default LLM) or with "llm" in serviceKinds
function isLLMProvider(id) {
  const p = AI_PROVIDERS[id];
  if (!p?.serviceKinds) return true;
  return p.serviceKinds.includes("llm");
}

// Provider display name for table badges: the stats payload already resolves
// custom node ids to names server-side; built-ins still arrive as raw ids
// (dahl, kiro) and are upgraded here to their display names. Fallback is the
// raw id itself — never a type label.
function resolveProviderDisplay(id) {
  return getProviderByAlias(id)?.name || AI_PROVIDERS[id]?.name || id;
}

// Provider label under the model in Recent Requests: the already-fetched
// provider-nodes map first (custom node ids → node names), built-in display
// names second. Unlike resolveProviderDisplay it never falls back to a raw
// node id — unresolvable ids render "—", never a guess, never a type label.
function resolveRecentProvider(id, names) {
  if (!id || id === "unknown") return "—";
  return names?.[id] || getProviderByAlias(id)?.name || AI_PROVIDERS[id]?.name || "—";
}
import Badge from "./Badge";
import Card from "./Card";
import { Skeleton } from "./Loading";
import OverviewCardsBase from "@/app/(dashboard)/dashboard/usage/components/OverviewCards";
import UsageTableBase from "@/app/(dashboard)/dashboard/usage/components/UsageTable";
import { fmt, fmtTime, fmtMs } from "@/app/(dashboard)/dashboard/usage/components/format";
import { buildUsageGroups } from "@/shared/utils/usageGrouping";
import dynamic from "next/dynamic";
const TOPOLOGY_SKELETON_NODES = [
  { left: "24%", top: "24%" },
  { left: "76%", top: "24%" },
  { left: "24%", top: "76%" },
  { left: "76%", top: "76%" },
];

function TopologySkeleton() {
  return (
    <div className="relative h-[320px] w-full min-w-0 overflow-hidden rounded-[14px] lg-surface lg-pane-flow sm:h-[480px]">
      <Skeleton className="absolute left-1/2 top-1/2 h-14 w-32 -translate-x-1/2 -translate-y-1/2 rounded-[16px]" />
      {TOPOLOGY_SKELETON_NODES.map((pos, i) => (
        <Skeleton
          key={i}
          className="absolute h-11 w-24 -translate-x-1/2 -translate-y-1/2 rounded-[14px] sm:w-28"
          style={{ left: pos.left, top: pos.top }}
        />
      ))}
    </div>
  );
}

function ChartBarsSkeleton({ height = "h-[180px]", bars = 8 }) {
  const heights = [45, 72, 55, 88, 62, 78, 50, 68];
  return (
    <div className={`flex w-full items-end gap-2 px-2 pb-3 ${height}`}>
      {Array.from({ length: bars }, (_, i) => (
        <Skeleton
          key={i}
          className="flex-1 rounded-[6px]"
          style={{ height: `${heights[i % heights.length]}%` }}
        />
      ))}
    </div>
  );
}

function UsageChartSkeleton() {
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
      <Skeleton className="h-9 w-48 rounded-full" />
      <ChartBarsSkeleton height="h-[220px]" bars={12} />
    </Card>
  );
}

function BreakdownChartSkeleton() {
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-7 w-24 rounded-full" />
      </div>
      <ChartBarsSkeleton height="h-[180px]" bars={7} />
    </Card>
  );
}

function OverviewCardsSkeleton() {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 sm:gap-4">
      {Array.from({ length: 5 }, (_, i) => (
        <Card key={i} className="flex min-w-0 flex-col items-center gap-2 px-3 py-4 text-center sm:px-4">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-6 w-20" />
        </Card>
      ))}
    </div>
  );
}

function RecentRequestsSkeleton() {
  return (
    <Card className="flex min-w-0 flex-col overflow-hidden" padding="sm" style={{ height: 480 }}>
      <div className="shrink-0 border-b border-border px-1 py-2">
        <Skeleton className="h-3 w-28" />
      </div>
      <div className="flex flex-1 flex-col gap-3 p-2">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="flex items-center gap-2">
            <Skeleton className="size-2 rounded-full" />
            <Skeleton className="h-3 flex-1" />
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-3 w-10" />
          </div>
        ))}
      </div>
    </Card>
  );
}

function UsageTableSkeleton() {
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-border-subtle px-4 py-3">
        <Skeleton className="h-4 w-44" />
      </div>
      <div className="px-4 py-3">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex items-center gap-3 border-b border-border-subtle py-1.5 last:border-0">
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="h-3 flex-1" />
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-3 w-16" />
          </div>
        ))}
      </div>
    </Card>
  );
}

export function UsageStatsSkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <OverviewCardsSkeleton />
      <div className="grid min-w-0 grid-cols-1 items-stretch gap-2 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)]">
        <TopologySkeleton />
        <RecentRequestsSkeleton />
      </div>
      <UsageChartSkeleton />
      <div className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-2">
        <BreakdownChartSkeleton />
        <BreakdownChartSkeleton />
      </div>
      <UsageTableSkeleton />
    </div>
  );
}

export function UsagePageSkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <Skeleton className="h-9 w-40 rounded-full" />
        <Skeleton className="h-9 w-56 rounded-full" />
      </div>
      <UsageStatsSkeleton />
    </div>
  );
}

// Lazy-load: keeps @xyflow/react and recharts out of the initial bundle
const ProviderTopology = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/ProviderTopology"), {
  ssr: false,
  loading: () => <TopologySkeleton />,
});
const UsageChart = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/UsageChart"), {
  ssr: false,
  loading: () => <UsageChartSkeleton />,
});
const ProviderBarChart = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/ProviderBarChart"), {
  ssr: false,
  loading: () => <BreakdownChartSkeleton />,
});
const TopModelsChart = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/TopModelsChart"), {
  ssr: false,
  loading: () => <BreakdownChartSkeleton />,
});

const OverviewCards = memo(OverviewCardsBase);
const UsageTable = memo(UsageTableBase);
const MemoProviderTopology = memo(ProviderTopology);
const MemoUsageChart = memo(UsageChart);
const MemoProviderBarChart = memo(ProviderBarChart);
const MemoTopModelsChart = memo(TopModelsChart);

function timeAgo(timestamp) {
  const t = new Date(timestamp).getTime();
  if (!Number.isFinite(t)) return "—";
  const diff = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

// m8: one shared 1s ticker for every TimeAgo on the page — the old code
// ran one interval per Recent Requests row (20 timers). The ticker starts
// on first subscribe and stops when the last row unmounts.
let sharedTickListeners = new Set();
let sharedTickTimer = null;
function subscribeSharedTick(fn) {
  sharedTickListeners.add(fn);
  if (!sharedTickTimer) {
    sharedTickTimer = setInterval(() => {
      if (document.hidden) return; // no re-rendering rows nobody can see
      for (const l of [...sharedTickListeners]) l(Date.now());
    }, 1000);
    sharedTickTimer?.unref?.();
  }
  return () => {
    sharedTickListeners.delete(fn);
    if (sharedTickListeners.size === 0 && sharedTickTimer) {
      clearInterval(sharedTickTimer);
      sharedTickTimer = null;
    }
  };
}

// Auto-update time display every second without re-rendering parent
function TimeAgo({ timestamp }) {
  const [, setTick] = useState(0);

  useEffect(() => subscribeSharedTick(setTick), []);

  return <>{timeAgo(timestamp)}</>;
}

function RecentRequests({ requests = [], providerNames = {} }) {
  return (
    <Card className="flex min-w-0 flex-col overflow-hidden" padding="sm" style={{ height: 480 }}>
      {/* Header */}
      <div className="px-1 py-2 border-b border-border shrink-0">
        <span className="text-xs font-semibold text-text-muted uppercase tracking-wide">Recent Requests</span>
      </div>

      {!requests.length ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center text-text-muted text-sm">
          <span>No requests yet.</span>
          <a href="/dashboard/endpoint" className="text-xs font-medium text-primary hover:underline">
            Create a key and send your first request →
          </a>
        </div>
      ) : (
        <div className="flex-1 overflow-auto">
          <table className="w-full min-w-[300px] border-collapse text-xs">
            <thead className="sticky top-0 bg-bg z-10">
              <tr className="border-b border-border">
                <th className="py-1.5 text-left font-semibold text-text-muted w-2"></th>
                <th className="py-1.5 text-left font-semibold text-text-muted">Model</th>
                <th className="py-1.5 pr-2 text-right font-semibold text-text-muted whitespace-nowrap">In / Out</th>
                <th className="py-1.5 px-2 border-l border-border/50 text-right font-semibold text-text-muted whitespace-nowrap">Latency</th>
                <th className="py-1.5 text-right font-semibold text-text-muted">When</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {requests.map((r, i) => {
                const ok = !r.status || r.status === "ok" || r.status === "success";
                // Serving provider as a dimmed sub-line under the model: no
                // new column, so the opt35 spacing stays intact on phones.
                const providerName = resolveRecentProvider(r.provider, providerNames);
                return (
                  <tr key={i} className="hover:bg-surface-2 transition-colors">
                    <td className="py-1.5">
                      <span className={`block w-1.5 h-1.5 rounded-full ${ok ? "bg-success" : "bg-error"}`} />
                    </td>
                    <td className="py-1.5 max-w-[120px]">
                      <div className="font-mono truncate" title={r.model}>{r.model}</div>
                      <div className="text-[11px] leading-tight text-text-muted truncate" title={providerName}>{providerName}</div>
                    </td>
                    <td className="py-1.5 pr-2 text-right whitespace-nowrap">
                      <span className="text-primary">{fmt(r.promptTokens)}↑</span>
                      {" "}
                      <span className="text-success">{fmt(r.completionTokens)}↓</span>
                    </td>
                    <td className="py-1.5 px-2 border-l border-border/50 text-right whitespace-nowrap font-mono">{r.latencyMs != null ? fmtMs(r.latencyMs) : "—"}</td>
                    <td className="py-1.5 text-right text-text-muted whitespace-nowrap"><TimeAgo timestamp={r.timestamp} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function sortData(dataMap, pendingMap = {}, sortBy, sortOrder) {
  return Object.entries(dataMap || {})
    .map(([key, data]) => {
      const totalTokens = (data.promptTokens || 0) + (data.completionTokens || 0);
      const totalCost = data.cost || 0;
      // Cost split is a token-share allocation of the (rate-accurate)
      // server total, not a per-rate recompute — the table labels these
      // columns "(est.)" for exactly that reason. cached is a subset of
      // prompt, so peel it out of the input share. ponytail: upgrade to
      // a stored per-component cost breakdown if exact cached-rate cost
      // display is needed.
      const cachedTokens = data.cachedTokens || 0;
      const nonCachedInput = Math.max(0, (data.promptTokens || 0) - cachedTokens);
      const inputCost = totalTokens > 0 ? nonCachedInput * (totalCost / totalTokens) : 0;
      const cachedCost = totalTokens > 0 ? cachedTokens * (totalCost / totalTokens) : 0;
      const outputCost = totalTokens > 0 ? (data.completionTokens || 0) * (totalCost / totalTokens) : 0;
      return { ...data, key, totalTokens, totalCost, inputCost, cachedCost, outputCost, pending: pendingMap[key] || 0 };
    })
    .sort((a, b) => {
      let valA = a[sortBy];
      let valB = b[sortBy];
      if (typeof valA === "string") valA = valA.toLowerCase();
      if (typeof valB === "string") valB = valB.toLowerCase();
      if (valA < valB) return sortOrder === "asc" ? -1 : 1;
      if (valA > valB) return sortOrder === "asc" ? 1 : -1;
      return 0;
    });
}

function getGroupKey(item, keyField) {
  switch (keyField) {
    case "rawModel": return item.rawModel || "Unknown Model";
    case "accountName": return item.accountName || (item.connectionId ? `Account ${item.connectionId}` : "Unknown Account");
    case "keyName": return item.apiKeyMasked ? (item.keyName === item.apiKeyMasked ? item.apiKeyMasked : `${item.keyName} (${item.apiKeyMasked})`) : item.keyName || "Unknown Key";
    case "endpoint": return item.endpoint || "Unknown Endpoint";
    default: return item[keyField] || "Unknown";
  }
}

function groupDataByKey(data, keyField) {
  if (!Array.isArray(data)) return [];
  const groups = {};
  data.forEach((item) => {
    const gk = getGroupKey(item, keyField);
    if (!groups[gk]) {
      groups[gk] = {
        groupKey: gk,
        summary: { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0, cost: 0, inputCost: 0, cachedCost: 0, outputCost: 0, lastUsed: null, pending: 0 },
        items: [],
      };
    }
    const s = groups[gk].summary;
    s.requests += item.requests || 0;
    s.promptTokens += item.promptTokens || 0;
    s.completionTokens += item.completionTokens || 0;
    s.cachedTokens += item.cachedTokens || 0;
    s.totalTokens += item.totalTokens || 0;
    s.cost += item.cost || 0;
    s.inputCost += item.inputCost || 0;
    s.cachedCost += item.cachedCost || 0;
    s.outputCost += item.outputCost || 0;
    s.pending += item.pending || 0;
    if (item.lastUsed && (!s.lastUsed || new Date(item.lastUsed) > new Date(s.lastUsed))) {
      s.lastUsed = item.lastUsed;
    }
    groups[gk].items.push(item);
  });
  return Object.values(groups);
}

const MODEL_COLUMNS = [
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last", align: "right" },
];

const ACCOUNT_COLUMNS = [
  { field: "accountName", label: "Account" },
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last", align: "right" },
];

const API_KEY_COLUMNS = [
  { field: "keyName", label: "API Key Name" },
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last", align: "right" },
];

const ENDPOINT_COLUMNS = [
  { field: "endpoint", label: "Endpoint" },
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last", align: "right" },
];

const MIN_ACTIVITY_FLASH_MS = 120;

const TABLE_OPTIONS = [
  { value: "model", label: "Usage by Model" },
  { value: "account", label: "Usage by Account" },
  { value: "apiKey", label: "Usage by API Key" },
  { value: "endpoint", label: "Usage by Endpoint" },
];

const PERIODS = [
  { value: "today", label: "Today" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "month", label: "Month" },
  { value: "60d", label: "60D" },
  { value: "all", label: "All" },
];

export default function UsageStats({ period: periodProp, setPeriod: setPeriodProp, hidePeriodSelector = false, range = null } = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const sortBy = searchParams.get("sortBy") || "rawModel";
  const sortOrder = searchParams.get("sortOrder") || "asc";

  const [periodStats, setPeriodStats] = useState(null);
  const [liveStats, setLiveStats] = useState(null);
  const [activeProviders, setActiveProviders] = useState([]);
  // Keep period data stable so live pending/recent updates do not recompute tables and charts.
  const stats = periodStats;
  const [loading, setLoading] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [tableView, setTableView] = useState("model");
  const [viewMode, setViewMode] = useState("costs");
  // R8: chart series for the overview-card sparklines (same endpoint the
  // UsageChart already uses; skipped for custom ranges, which have none).
  const [series, setSeries] = useState(null);
  const [buckets, setBuckets] = useState(null);
  const [bucketsState, setBucketsState] = useState("loading");
  const [statsError, setStatsError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [providers, setProviders] = useState([]);
  const [providerNames, setProviderNames] = useState({});
  const [providersError, setProvidersError] = useState(false);
  // Requests with no connection never enter byAccount — disclose the gap
  // instead of letting the account view silently sum below the total.
  const accountGap = useMemo(() => {
    if (!stats?.byAccount || typeof stats?.totalRequests !== "number") return 0;
    const sum = Object.values(stats.byAccount).reduce((a, it) => a + (it.requests || 0), 0);
    return Math.max(0, stats.totalRequests - sum);
  }, [stats]);
  const [periodLocal, setPeriodLocal] = useState("today");
  const isInitialLoad = useRef(true);
  const hasLoadedStats = useRef(false);
  const period = periodProp ?? periodLocal;
  const setPeriod = setPeriodProp ?? setPeriodLocal;

  // Fetch connected providers once, deduplicate by provider type
  // Always include noAuth free providers (e.g. opencode) regardless of connections
  useEffect(() => {
    Promise.all([
      fetch("/api/providers?lite=1").then((r) => r.ok ? r.json() : null),
      fetch("/api/provider-nodes").then((r) => r.ok ? r.json() : null),
    ])
      .then(([d, nodesData]) => {
        if (!d || !nodesData) { setProvidersError(true); return; }
        setProvidersError(false);
        // Display names for the byProvider chart: built-in display names
        // first, custom node names override (node ids are not built-in ids).
        const names = {};
        for (const [id, cfg] of Object.entries(AI_PROVIDERS)) if (cfg?.name) names[id] = cfg.name;
        for (const node of (nodesData?.nodes || [])) if (node.id && node.name) names[node.id] = node.name;
        setProviderNames(names);
        // Build node name/type lookups for custom providers
        const nodeNameMap = {};
        const nodeTypeMap = {};
        for (const node of (nodesData?.nodes || [])) {
          nodeNameMap[node.id] = node.name;
          nodeTypeMap[node.id] = node.type;
        }
        const seen = new Set();
        const unique = (d?.connections || []).filter((c) => {
          if (c.isActive === false) return false;
          if (!isLLMProvider(c.provider)) return false;
          if (AI_PROVIDERS[c.provider]?.hidden) return false;
          if (seen.has(c.provider)) return false;
          seen.add(c.provider);
          return true;
        }).map((c) => ({
          ...c,
          nodeName: nodeNameMap[c.provider] || null,
          providerType: nodeTypeMap[c.provider] || null,
        }));
        const noAuthProviders = Object.values(FREE_PROVIDERS)
          .filter((p) => p.noAuth && !p.hidden && !seen.has(p.id) && isLLMProvider(p.id))
          .map((p) => ({ provider: p.id, name: p.name }));
        setProviders([...unique, ...noAuthProviders]);
      })
      .catch(() => { setProvidersError(true); });
  }, []);

  // Fetch filtered stats via REST when period changes. AbortController
  // guards against a slow stale response overwriting a newer period, and
  // failures surface in a banner instead of silently leaving stale numbers
  // on screen as if they were the newly selected period.
  useEffect(() => {
    if (period === "custom" && !(range?.start && range?.end && range.start <= range.end)) {
      setStatsError("Pick a valid custom range (start on or before end) to load stats.");
      setFetching(false);
      setLoading(false);
      return;
    }
    // First load: show full spinner; subsequent: show subtle fetching indicator
    if (isInitialLoad.current) {
      isInitialLoad.current = false;
      setLoading(true);
    } else {
      setFetching(true);
    }
    const controller = new AbortController();
    const rangeQuery = period === "custom" ? `&start=${range.start}&end=${range.end}` : "";
    fetch(`/api/usage/stats?period=${period}${rangeQuery}`, { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`Stats request failed (${r.status})`);
        return r.json();
      })
      .then((data) => {
        if (data) {
          hasLoadedStats.current = true;
          setPeriodStats((prev) => ({ ...prev, ...data }));
          setStatsError("");
        }
      })
      .catch((e) => {
        if (e?.name === "AbortError") return;
        setStatsError("Couldn't load usage stats for this period.");
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setLoading(false);
        setFetching(false);
      });
    if (period !== "custom") {
      setBucketsState("loading");
      fetch(`/api/usage/chart?period=${period}`, { signal: controller.signal })
        .then(async (r) => {
          if (!r.ok) throw new Error(`Chart request failed (${r.status})`);
          return r.json();
        })
        .then((rows) => {
          if (!Array.isArray(rows)) throw new Error("Chart data was not a list");
          setBuckets(rows);
          setBucketsState("ready");
          setSeries({
            requests: rows.map((b) => b.requests || 0),
            tokens: rows.map((b) => b.tokens || 0),
            cost: rows.map((b) => b.cost || 0),
            cached: rows.map((b) => b.cached || 0),
            completion: rows.map((b) => b.completion || 0),
          });
        })
        .catch((e) => {
          if (e?.name === "AbortError") return;
          setBucketsState("error");
        });
    } else {
      setSeries(null);
      setBuckets(null);
      setBucketsState("ready");
    }
    return () => controller.abort();
  }, [period, range?.start, range?.end, reloadNonce]);

  // SSE connection - real-time updates for activeRequests + recentRequests
  // only. Closed while the tab is hidden (a background tab doesn't need a
  // live stream or the server pushes behind it) and reopened on return.
  useEffect(() => {
    let es = null;
    const connect = () => {
      if (es || document.hidden) return;
      es = new EventSource("/api/usage/stream");
      es.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data);
          // Always merge only real-time fields, never overwrite full stats from REST
          setLiveStats({
            activeRequests: data.activeRequests,
            recentRequests: data.recentRequests,
            errorProvider: data.errorProvider,
            pending: data.pending,
          });
          if (hasLoadedStats.current) setLoading(false);
        } catch (err) {
          console.error("[SSE CLIENT] parse error:", err);
        }
      };
      es.onerror = () => { if (hasLoadedStats.current) setLoading(false); };
    };
    const disconnect = () => { es?.close(); es = null; };
    const onVisibility = () => (document.hidden ? disconnect() : connect());
    connect();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      disconnect();
    };
  }, []);

  const toggleSort = useCallback((tableType, field) => {
    const params = new URLSearchParams(searchParams.toString());
    if (params.get("sortBy") === field) {
      params.set("sortOrder", params.get("sortOrder") === "asc" ? "desc" : "asc");
    } else {
      params.set("sortBy", field);
      params.set("sortOrder", "asc");
    }
    router.replace(`?${params.toString()}`, { scroll: false });
  }, [searchParams, router]);

  // Compute active table data
  const activeTableConfig = useMemo(() => {
    if (!stats) return null;
    switch (tableView) {
      case "model": {
        const pendingMap = liveStats?.pending?.byModel || stats.pending?.byModel || {};
        return {
          columns: MODEL_COLUMNS,
          groupedData: buildUsageGroups(stats.byModel, pendingMap, sortBy, sortOrder, "rawModel"),
          storageKey: "usage-stats:expanded-models",
          emptyMessage: "No usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="px-3 py-3 sm:px-6 text-text-muted">—</td>
              <td className="px-3 py-3 sm:px-6 text-right">{fmt(group.summary.requests)}</td>
              <td className="px-3 py-3 sm:px-6 text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className={`px-3 py-3 sm:px-6 font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.rawModel}</td>
              <td className="px-3 py-3 sm:px-6"><Badge variant={item.pending > 0 ? "primary" : "neutral"} size="sm">{resolveProviderDisplay(item.provider)}</Badge></td>
              <td className="px-3 py-3 sm:px-6 text-right">{fmt(item.requests)}</td>
              <td className="px-3 py-3 sm:px-6 text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "account": {
        const pendingMap = {};
        const accountPending = liveStats?.pending?.byAccount || stats.pending?.byAccount;
        if (accountPending) {
          Object.entries(stats.byAccount || {}).forEach(([accountKey, data]) => {
            const connPending = accountPending[data.connectionId];
            if (connPending) {
              // Pending keys are built from the RAW provider token; the display
            // field is a node name for custom nodes and would never match.
            const rawProvider = data.providerRaw || data.provider;
            const modelKey = rawProvider ? `${data.rawModel} (${rawProvider})` : data.rawModel;
              pendingMap[accountKey] = connPending[modelKey] || 0;
            }
          });
        }
        return {
          columns: ACCOUNT_COLUMNS,
          groupedData: buildUsageGroups(stats.byAccount, pendingMap, sortBy, sortOrder, "accountName"),
          storageKey: "usage-stats:expanded-accounts",
          emptyMessage: "No account-specific usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="px-3 py-3 sm:px-6 text-text-muted">—</td>
              <td className="px-3 py-3 sm:px-6 text-text-muted">—</td>
              <td className="px-3 py-3 sm:px-6 text-right">{fmt(group.summary.requests)}</td>
              <td className="px-3 py-3 sm:px-6 text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className={`px-3 py-3 sm:px-6 font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.accountName || (item.connectionId ? `Account ${item.connectionId}` : "—")}</td>
              <td className={`px-3 py-3 sm:px-6 font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.rawModel}</td>
              <td className="px-3 py-3 sm:px-6"><Badge variant={item.pending > 0 ? "primary" : "neutral"} size="sm">{resolveProviderDisplay(item.provider)}</Badge></td>
              <td className="px-3 py-3 sm:px-6 text-right">{fmt(item.requests)}</td>
              <td className="px-3 py-3 sm:px-6 text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "apiKey": {
        return {
          columns: API_KEY_COLUMNS,
          groupedData: buildUsageGroups(stats.byApiKey, {}, sortBy, sortOrder, "keyName"),
          storageKey: "usage-stats:expanded-apikeys",
          emptyMessage: "No API key usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="px-3 py-3 sm:px-6 text-text-muted">—</td>
              <td className="px-3 py-3 sm:px-6 text-text-muted">—</td>
              <td className="px-3 py-3 sm:px-6 text-right">{fmt(group.summary.requests)}</td>
              <td className="px-3 py-3 sm:px-6 text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className="px-3 py-3 sm:px-6 font-medium font-mono text-xs">{item.apiKeyMasked || item.keyName}</td>
              <td className="px-3 py-3 sm:px-6">{item.rawModel}</td>
              <td className="px-3 py-3 sm:px-6"><Badge variant="neutral" size="sm">{resolveProviderDisplay(item.provider)}</Badge></td>
              <td className="px-3 py-3 sm:px-6 text-right">{fmt(item.requests)}</td>
              <td className="px-3 py-3 sm:px-6 text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "endpoint":
      default: {
        return {
          columns: ENDPOINT_COLUMNS,
          groupedData: buildUsageGroups(stats.byEndpoint, {}, sortBy, sortOrder, "endpoint"),
          storageKey: "usage-stats:expanded-endpoints",
          emptyMessage: "No endpoint usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="px-3 py-3 sm:px-6 text-text-muted">—</td>
              <td className="px-3 py-3 sm:px-6 text-text-muted">—</td>
              <td className="px-3 py-3 sm:px-6 text-right">{fmt(group.summary.requests)}</td>
              <td className="px-3 py-3 sm:px-6 text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className="px-3 py-3 sm:px-6 font-medium font-mono text-sm">{item.endpoint}</td>
              <td className="px-3 py-3 sm:px-6">{item.rawModel}</td>
              <td className="px-3 py-3 sm:px-6"><Badge variant="neutral" size="sm">{resolveProviderDisplay(item.provider)}</Badge></td>
              <td className="px-3 py-3 sm:px-6 text-right">{fmt(item.requests)}</td>
              <td className="px-3 py-3 sm:px-6 text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
    }
  }, [stats, liveStats?.pending, tableView, sortBy, sortOrder]);

  // Client-side CSV of the currently loaded breakdown (no extra request).
  const exportCsv = () => {
    if (!activeTableConfig) return;
    const esc = (v) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const dataCols = activeTableConfig.columns.filter((c) => !["requests", "lastUsed"].includes(c.field));
    const cell = (item, field) => (field === "keyName" ? item.apiKeyMasked || item.keyName || "" : item[field] ?? "");
    const lines = [
      ["Group", ...dataCols.map((c) => c.label), "Requests", "Input Tokens", "Cached Tokens", "Output Tokens", "Total Tokens", "Cost (USD, est.)", "Last Used"].map(esc).join(","),
    ];
    for (const group of activeTableConfig.groupedData) {
      for (const item of group.items) {
        lines.push([
          group.groupKey,
          ...dataCols.map((c) => cell(item, c.field)),
          item.requests || 0,
          item.promptTokens || 0,
          item.cachedTokens || 0,
          item.completionTokens || 0,
          item.totalTokens || 0,
          (item.totalCost || item.cost || 0).toFixed(4),
          item.lastUsed || "",
        ].map(esc).join(","));
      }
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `usage-${tableView}-${period}.csv`;
    a.click();
    // Revoking synchronously can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!stats && !loading) {
    return (
      <div className="flex flex-col items-start gap-2 text-sm">
        <span className="text-red-500">{statsError || "Failed to load usage statistics."}</span>
        <button type="button" onClick={() => setReloadNonce((n) => n + 1)} className="font-medium text-primary hover:underline">
          Retry
        </button>
      </div>
    );
  }

  const spinner = (
    <div className="flex items-center justify-center py-12 text-text-muted">
      <span className="material-symbols-outlined text-[32px] animate-spin">progress_activity</span>
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {/* Period selector (hidden when controlled by parent) */}
      {!hidePeriodSelector && (
        <div className="flex w-full items-center gap-2 sm:w-auto sm:self-end">
          <div className="grid flex-1 grid-cols-6 items-center gap-1 rounded-full lg-inset p-1 sm:flex sm:flex-none">
            {PERIODS.map((p) => (
              <button
                key={p.value}
                onClick={() => setPeriod(p.value)}
                disabled={fetching}
                className={`rounded-full px-3 py-1 text-sm font-medium transition-colors ${period === p.value ? "bg-[#e56a4a] text-white shadow-sm" : "text-text-muted hover:bg-surface-2 hover:text-text-main"}`}
              >
                {p.label}
              </button>
            ))}
          </div>
          {fetching && (
            <span className="material-symbols-outlined text-[16px] text-text-muted animate-spin">progress_activity</span>
          )}
        </div>
      )}

      {fetching && stats && !statsError && (
        <p className="-mb-3 flex items-center gap-1.5 text-xs text-text-muted" role="status">
          <span className="material-symbols-outlined animate-spin text-[14px]">progress_activity</span>
          Updating…
        </p>
      )}
      {statsError && stats && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-300" role="alert">
          <span>{statsError} Showing the previous data.</span>
          <button type="button" onClick={() => setReloadNonce((n) => n + 1)} className="font-medium underline">
            Retry
          </button>
        </div>
      )}

      {/* Overview cards */}
      {loading ? spinner : <OverviewCards stats={stats} series={series} />}
      {!loading && stats && (
        <p className="-mt-3 text-xs text-text-muted">
          Some providers don&apos;t report token usage — their requests are counted,
          but token and cost totals undercount.
        </p>
      )}

      {/* Provider topology + Recent Requests */}
      {loading ? spinner : (
        <div className="grid min-w-0 grid-cols-1 items-stretch gap-2 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)]">
          <ProviderTopology
            providers={providers}
            activeRequests={liveStats?.activeRequests || stats.activeRequests || []}
            lastProvider={liveStats?.recentRequests?.[0]?.provider || stats.recentRequests?.[0]?.provider || ""}
            errorProvider={liveStats?.errorProvider || stats.errorProvider || ""}
            loadError={providersError}
          />
          <RecentRequests requests={liveStats?.recentRequests || stats.recentRequests || []} providerNames={providerNames} />
        </div>
      )}

      {/* Token / Cost chart - sync period (no chart for custom ranges) */}
      {loading ? spinner : period === "custom" ? null : (
        <UsageChart period={period} buckets={buckets} bucketsState={bucketsState} onRetryBuckets={() => setReloadNonce((n) => n + 1)} />
      )}

      {/* Provider and model breakdown charts */}
      {!loading && (stats.byProvider || stats.byModel) && (
        <div className="grid min-w-0 grid-cols-1 gap-2 lg:grid-cols-2">
          <ProviderBarChart byProvider={stats.byProvider} providerNames={providerNames} />
          <TopModelsChart byModel={stats.byModel} />
        </div>
      )}

      {/* Table with dropdown selector */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <select
              aria-label="Usage breakdown"
              value={tableView}
              onChange={(e) => setTableView(e.target.value)}
              className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm font-medium text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50 sm:w-auto"
              style={{ colorScheme: 'auto' }}
            >
              {TABLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={exportCsv}
              disabled={!stats || loading || !activeTableConfig?.groupedData?.length}
              className="flex shrink-0 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm font-medium text-text-muted transition-colors hover:text-primary disabled:opacity-50"
              title="Download this breakdown as CSV"
            >
              <span className="material-symbols-outlined text-[16px]">download</span>
              CSV
            </button>
          </div>
          <div className="grid grid-cols-2 items-center gap-1 rounded-lg border border-border bg-bg-subtle p-1 sm:flex">
            <button
              onClick={() => setViewMode("costs")}
              className={`px-3 py-1 rounded-full text-sm font-medium transition-colors ${viewMode === "costs" ? "bg-primary text-white shadow-sm" : "text-text-muted hover:text-text-main hover:bg-surface-2"}`}
            >
              Costs
            </button>
            <button
              onClick={() => setViewMode("tokens")}
              className={`px-3 py-1 rounded-full text-sm font-medium transition-colors ${viewMode === "tokens" ? "bg-primary text-white shadow-sm" : "text-text-muted hover:text-text-main hover:bg-surface-2"}`}
            >
              Tokens
            </button>
          </div>
        </div>
        {loading ? spinner : activeTableConfig && (
          <UsageTable
            title=""
            columns={activeTableConfig.columns}
            groupedData={activeTableConfig.groupedData}
            tableType={tableView}
            sortBy={sortBy}
            sortOrder={sortOrder}
            onToggleSort={toggleSort}
            viewMode={viewMode}
            storageKey={activeTableConfig.storageKey}
            renderSummaryCells={activeTableConfig.renderSummaryCells}
            renderDetailCells={activeTableConfig.renderDetailCells}
            emptyMessage={activeTableConfig.emptyMessage}
          />
        )}
        {!loading && tableView === "account" && accountGap > 0 && (
          <p className="text-xs text-text-muted">{fmt(accountGap)} requests have no account and aren&apos;t shown in this view.</p>
        )}
      </div>
    </div>
  );
}
