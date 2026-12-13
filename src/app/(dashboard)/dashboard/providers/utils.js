export const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "error", label: "Error" },
  { value: "cooldown", label: "Cooldown" },
  { value: "inactive", label: "Inactive" },
  { value: "none", label: "No connection" },
];

// noAuth providers (e.g. free proxies) are always usable even though they
// never have a stored connection record, so they never fall into "none".
export function getConnectionStatus(stats, isNoAuth = false) {
  if (isNoAuth) return "active";
  if (!stats || stats.total === 0) return "none";
  return stats.allDisabled ? "inactive" : "active";
}

export function matchesStatusFilter(statusFilter, stats, isNoAuth = false) {
  if (statusFilter === "all") return true;
  // Error/Cooldown are health overlays, not primary connection states: a
  // provider can be active AND have erroring connections, so these match on
  // the summary counters instead of getConnectionStatus. `error` comes from
  // /api/providers?summary=1. There is no per-connection cooldown counter in
  // the summary yet, so cooldown derives from a summary `cooldown`/`cooling`
  // count when the backend provides one, else from the provider breaker
  // (open = cooling down, half-open = probing after cooldown).
  if (statusFilter === "error") return (stats?.error || 0) > 0;
  if (statusFilter === "cooldown") {
    if ((stats?.cooldown || 0) > 0 || (stats?.cooling || 0) > 0) return true;
    const state = stats?.breaker?.state;
    return state === "open" || state === "half-open";
  }
  return getConnectionStatus(stats, isNoAuth) === statusFilter;
}
