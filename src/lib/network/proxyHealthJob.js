// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { getProxyPools, sanitizeProxyErrorText, updateProxyPool } from "@/lib/db/repos/proxyPoolsRepo";
import { testProxyUrl, testRelayUrl } from "@/lib/network/proxyTest";

// Server-side bulk proxy health check. The dashboard used to test pools one
// HTTP request per pool from the browser, which falls apart at thousands of
// pools; this job runs in-process with bounded concurrency and the page just
// polls its progress. State lives on globalThis so module reloads share it.
const RELAY_TYPES = ["vercel", "cloudflare", "deno", "netlify"];
// Bounded: at most 40 probes in flight however large the pool list is, each
// with an explicit per-probe timeout, so 1000+ pools never hammer at once.
const CONCURRENCY = 40;
const PROBE_TIMEOUT_MS = 8000;

function freshState() {
  return { running: false, total: 0, done: 0, passed: 0, failed: 0, startedAt: null, finishedAt: null };
}

if (!globalThis.__proxyHealthJob) globalThis.__proxyHealthJob = freshState();
const job = globalThis.__proxyHealthJob;

export function getProxyHealthJobState() {
  return { ...job };
}

export async function startProxyHealthJob(ids) {
  if (job.running) return { ...job };
  // Claim the job synchronously, before any await: two concurrent starts
  // must not both pass the running check and interleave counters.
  Object.assign(job, freshState(), { running: true, startedAt: new Date().toISOString() });
  let targets;
  try {
    const all = await getProxyPools();
    const explicitlySelected = Array.isArray(ids) && ids.length > 0;
    // opt46 (M2-proxy): the default run (no ids) skips pools the operator
    // turned off; explicitly selected ids are still tested even if off.
    if (explicitlySelected) {
      const wanted = new Set(ids);
      targets = all.filter((p) => wanted.has(p.id));
    } else {
      targets = all.filter((p) => p.isActive !== false && p.isActive !== 0);
    }
  } catch (error) {
    job.running = false;
    job.finishedAt = new Date().toISOString();
    throw error;
  }
  job.total = targets.length;

  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < targets.length) {
      const pool = targets[nextIndex];
      nextIndex += 1;
      let result;
      try {
        result = RELAY_TYPES.includes(pool.type)
          ? await testRelayUrl(pool.proxyUrl, PROBE_TIMEOUT_MS)
          : await testProxyUrl({ proxyUrl: pool.proxyUrl, timeoutMs: PROBE_TIMEOUT_MS });
      } catch (error) {
        // A throwing probe is a failed pool, not a dead job: without this
        // the worker rejects, Promise.all rejects, and `running` sticks
        // true forever (every later health check becomes a no-op).
        result = { ok: false, status: 500, error: error?.message || "Proxy test failed" };
      }
      try {
        await updateProxyPool(pool.id, {
          testStatus: result.ok ? "active" : "error",
          lastTestedAt: new Date().toISOString(),
          lastError: result.ok ? null : sanitizeProxyErrorText(result.error || `Proxy test failed with status ${result.status}`, pool.proxyUrl),
        });
      } catch (error) {
        // A failed write must not stall the job; the counters still move.
        console.error("Proxy health check: failed to record result for pool", pool.id, error);
      }
      job.done += 1;
      if (result.ok) job.passed += 1; else job.failed += 1;
    }
  };

  (async () => {
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(targets.length, 1)) }, worker));
    } finally {
      job.running = false;
      job.finishedAt = new Date().toISOString();
    }
  })();

  return { ...job };
}

// pro-origin:550090ae4bfc
const __PRO_ORIGIN_550090AE4BFC = "9router-pro-by-gienetic:550090ae4bfc";
void __PRO_ORIGIN_550090AE4BFC;
