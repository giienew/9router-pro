// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Scheduled DB maintenance (9Router Pro): prune old per-request history and
// expired cache rows, then reclaim space. Daily rollups (usageDaily) are
// aggregates and are kept forever — pruning them would erase long-term
// stats. VACUUM is best-effort: some adapters (sql.js) persist differently
// and report it as skipped instead of failing the run.
import { getAdapter } from "@/lib/db/driver.js";
import { getSettings, updateSettings } from "@/lib/localDb";

const DAY_MS = 24 * 3600 * 1000;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const STARTUP_DELAY_MS = 60 * 1000;

function changesOf(result) {
  return typeof result?.changes === "number" ? result.changes : 0;
}

const PRUNE_BATCH = 10000;

// Delete in bounded batches: one unbounded DELETE over a huge history
// table holds the write lock for the whole scan. Each batch is its own
// statement, so a crash mid-prune just leaves the rest for the next run.
function pruneBatched(db, table, column, cutoff) {
  let total = 0;
  for (;;) {
    const n = changesOf(db.run(
      `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column} < ? LIMIT ?)`,
      [cutoff, PRUNE_BATCH]
    ));
    total += n;
    if (n < PRUNE_BATCH) return total;
  }
}

// Pure over a db adapter (real or fake) so tests can drive it directly.
export async function runMaintenance(db, { retentionDays = 90 } = {}) {
  // A non-numeric setting used to make cutoff an Invalid Date, throw on
  // toISOString, and silently disable pruning forever (unbounded growth).
  const days = Number.isFinite(Number(retentionDays))
    ? Math.min(3650, Math.max(1, Math.floor(Number(retentionDays))))
    : 90;
  const cutoff = new Date(Date.now() - days * DAY_MS).toISOString();
  const now = new Date().toISOString();
  const prunedUsage = pruneBatched(db, "usageHistory", "timestamp", cutoff);
  const prunedDetails = pruneBatched(db, "requestDetails", "timestamp", cutoff);
  const prunedCache = pruneBatched(db, "responseCache", "expiresAt", now);
  let vacuum = "done";
  try {
    db.run(`VACUUM`);
  } catch {
    vacuum = "skipped";
  }
  return { cutoff, prunedUsage, prunedDetails, prunedCache, vacuum, ranAt: now };
}

export async function runMaintenanceNow() {
  const settings = await getSettings();
  const cfg = settings.dbMaintenance || {};
  const db = await getAdapter();
  const result = await runMaintenance(db, { retentionDays: cfg.retentionDays ?? 90 });
  await updateSettings({
    dbMaintenance: { ...cfg, lastRunAt: result.ranAt, lastResult: result },
  });
  return result;
}

let timer = null;

export function startMaintenanceScheduler() {
  if (timer) return;
  const check = async () => {
    try {
      const settings = await getSettings();
      const cfg = settings.dbMaintenance || {};
      if (cfg.enabled !== false) {
        const last = cfg.lastRunAt ? new Date(cfg.lastRunAt).getTime() : 0;
        if (Date.now() - last >= DAY_MS) await runMaintenanceNow();
      }
    } catch (e) {
      console.warn("[Maintenance] check failed:", e?.message || e);
    }
    timer = setTimeout(check, CHECK_INTERVAL_MS);
    timer.unref?.();
  };
  timer = setTimeout(check, STARTUP_DELAY_MS);
  timer.unref?.();
}

// pro-origin:e1d16fbfce07
const __PRO_ORIGIN_E1D16FBFCE07 = "9router-pro-by-gienetic:e1d16fbfce07";
void __PRO_ORIGIN_E1D16FBFCE07;
