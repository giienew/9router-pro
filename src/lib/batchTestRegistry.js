// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Stop flags for running batch provider tests, keyed by a client-supplied
// jobId. The batch route registers its jobId and polls the flag between
// connections; the stop route flips it. In-memory only — a restart simply
// forgets running jobs.
const g = globalThis;
if (!g.__batchTestJobs) g.__batchTestJobs = new Map();
const jobs = g.__batchTestJobs;

export function registerBatchJob(id) {
  jobs.set(id, { stopped: false, at: Date.now() });
}

export function stopBatchJob(id) {
  const job = jobs.get(id);
  if (!job) return false;
  job.stopped = true;
  return true;
}

export function isBatchStopped(id) {
  return !!jobs.get(id)?.stopped;
}

export function clearBatchJob(id) {
  jobs.delete(id);
}

// pro-origin:7ef96cac3ad7
const __PRO_ORIGIN_7EF96CAC3AD7 = "9router-pro-by-gienetic:7ef96cac3ad7";
void __PRO_ORIGIN_7EF96CAC3AD7;
