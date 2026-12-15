// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Shared providers summary cache (opt14 m3). Previously module-level state
// inside api/providers/route.js, unreachable from [id] PUT/DELETE and
// test-batch, so those writes left stale counts for up to 30s. Every
// providers write path imports this module and invalidates after mutating.
// Next.js route modules share this lib module instance in one server process.
let cache = { at: 0, data: null };

export const STATS_TTL_MS = 30_000;

export function getStatsCache() {
  return cache;
}

export function setStatsCache(data) {
  cache = { at: Date.now(), data };
}

export function invalidateStatsCache() {
  cache = { at: 0, data: null };
}

// pro-origin:6dab06e5cdc8
const __PRO_ORIGIN_6DAB06E5CDC8 = "9router-pro-by-gienetic:6dab06e5cdc8";
void __PRO_ORIGIN_6DAB06E5CDC8;
