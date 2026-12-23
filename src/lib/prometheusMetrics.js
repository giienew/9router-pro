// Prometheus metrics (9Router Pro) — Bifrost-style observability without
// a metrics dependency. Counters live in-process (reset on restart, the
// Prometheus convention); gauges are collected per scrape in the route.
// Label values are fixed enums only — never model/key/provider names —
// so cardinality stays bounded no matter how large the fleet grows.

const state = (globalThis.__proPrometheusMetrics ??= {
  chatRequests: new Map(), // "2xx" -> count
  cacheEvents: new Map(), // "ram"|"exact"|"semantic"|"miss" -> count
});

export function recordChatRequest(status) {
  const cls = `${Math.floor((Number(status) || 0) / 100)}xx`;
  state.chatRequests.set(cls, (state.chatRequests.get(cls) || 0) + 1);
}

export function recordCacheEvent(kind) {
  if (!["ram", "exact", "semantic", "miss"].includes(kind)) return;
  state.cacheEvents.set(kind, (state.cacheEvents.get(kind) || 0) + 1);
}

export function escapeLabelValue(value) {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : "0";
}

// Render the exposition text. `g` carries the gauges collected by the
// route (process, DB counts, breakers, cache sizes, usage today).
export function renderPrometheusMetrics(g = {}) {
  const lines = [];
  const metric = (name, type, help, samples) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples);
  };
  const sample = (name, value, labels) =>
    labels ? `${name}{${labels}} ${num(value)}` : `${name} ${num(value)}`;

  metric("ninerouter_up", "gauge", "1 when the router process is serving.", [
    sample("ninerouter_up", 1),
  ]);
  metric("ninerouter_build_info", "gauge", "Build version info.", [
    sample("ninerouter_build_info", 1, `version="${escapeLabelValue(g.version || "unknown")}"`),
  ]);
  metric("ninerouter_process_uptime_seconds", "gauge", "Seconds since the Node process started.", [
    sample("ninerouter_process_uptime_seconds", g.uptimeSeconds),
  ]);
  metric("ninerouter_process_resident_memory_bytes", "gauge", "Resident set size of the Node process.", [
    sample("ninerouter_process_resident_memory_bytes", g.rssBytes),
  ]);
  metric("ninerouter_nodejs_heap_used_bytes", "gauge", "V8 heap currently used.", [
    sample("ninerouter_nodejs_heap_used_bytes", g.heapUsedBytes),
  ]);
  metric("ninerouter_nodejs_heap_total_bytes", "gauge", "V8 heap currently allocated.", [
    sample("ninerouter_nodejs_heap_total_bytes", g.heapTotalBytes),
  ]);
  metric("ninerouter_db_up", "gauge", "1 when the SQLite database answers.", [
    sample("ninerouter_db_up", g.dbUp ? 1 : 0),
  ]);
  metric("ninerouter_connections", "gauge", "Stored provider connections by state.", [
    sample("ninerouter_connections", g.connectionsTotal, 'state="total"'),
    sample("ninerouter_connections", g.connectionsActive, 'state="active"'),
  ]);
  metric("ninerouter_api_keys", "gauge", "Dashboard API keys by state.", [
    sample("ninerouter_api_keys", g.apiKeysTotal, 'state="total"'),
    sample("ninerouter_api_keys", g.apiKeysActive, 'state="active"'),
  ]);
  metric("ninerouter_combos", "gauge", "Configured combos.", [
    sample("ninerouter_combos", g.combos),
  ]);
  metric("ninerouter_proxy_pools", "gauge", "Configured proxy pools.", [
    sample("ninerouter_proxy_pools", g.proxyPools),
  ]);
  metric("ninerouter_breakers", "gauge", "Provider circuit breakers by state.", [
    sample("ninerouter_breakers", g.breakersOpen, 'state="open"'),
    sample("ninerouter_breakers", g.breakersHalfOpen, 'state="half_open"'),
    sample("ninerouter_breakers", g.breakersPreTrip, 'state="pre_trip"'),
  ]);
  metric("ninerouter_cache_entries", "gauge", "Unexpired response-cache entries by layer.", [
    sample("ninerouter_cache_entries", g.cacheExactEntries, 'layer="exact"'),
    sample("ninerouter_cache_entries", g.cacheSemanticEntries, 'layer="semantic"'),
  ]);
  metric("ninerouter_usage_today_requests", "gauge", "Recorded requests since UTC midnight.", [
    sample("ninerouter_usage_today_requests", g.usageTodayRequests),
  ]);
  metric("ninerouter_usage_today_tokens", "gauge", "Prompt+completion tokens since UTC midnight.", [
    sample("ninerouter_usage_today_tokens", g.usageTodayTokens),
  ]);
  metric("ninerouter_usage_today_cost_usd", "gauge", "Recorded cost in USD since UTC midnight.", [
    sample("ninerouter_usage_today_cost_usd", g.usageTodayCostUsd),
  ]);

  const chatSamples = ["2xx", "3xx", "4xx", "5xx"].map((cls) =>
    sample("ninerouter_chat_requests_total", state.chatRequests.get(cls) || 0, `status_class="${cls}"`),
  );
  metric("ninerouter_chat_requests_total", "counter", "Chat completion requests by status class since process start.", chatSamples);

  const cacheSamples = ["ram", "exact", "semantic", "miss"].map((kind) =>
    sample("ninerouter_cache_events_total", state.cacheEvents.get(kind) || 0, `result="${kind}"`),
  );
  metric("ninerouter_cache_events_total", "counter", "Response-cache lookups by result since process start (opt-in cache only).", cacheSamples);

  return `${lines.join("\n")}\n`;
}
