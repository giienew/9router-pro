import { EventEmitter } from "events";
import { createHash } from "crypto";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getMeta, setMeta } from "../helpers/metaStore.js";
import { emitUsageWebhook, maskApiKeyForWebhook } from "@/lib/webhookEvents.js";
import { maskApiKey } from "@/shared/utils/maskApiKey.js";
import { hashApiKey, isHashedApiKey, parseHashedApiKey } from "@/shared/utils/apiKey.js";
import { countryFlag } from "@/shared/utils/clientMeta.js";

// Output bucket key for byApiKey stats. The full API key must never leave the
// server inside a stats payload, but a bare mask can still collide between
// keys that share prefix and suffix — so the bucket is mask + a short hash of
// the full key: unique per real key, reveals nothing about it.
function apiKeyBucketKey(fullKey, model, provider) {
  if (!fullKey || typeof fullKey !== "string") return "local-no-key";
  const digest = createHash("sha256").update(fullKey.trim()).digest("hex").slice(0, 10);
  return `${maskApiKey(fullKey) || "key"}#${digest}|${model}|${provider || "unknown"}`;
}

const PENDING_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const ERROR_HIGHLIGHT_MS = 10 * 1000;
const RING_CAP = 50;
const CONN_CACHE_TTL_MS = 30 * 1000;
const PERIOD_MS = { "24h": 86400000, "7d": 604800000, "30d": 2592000000, "60d": 5184000000 };

// In-memory state shared across Next.js modules
if (!global._pendingRequests) global._pendingRequests = { byModel: {}, byAccount: {} };
if (!global._lastErrorProvider) global._lastErrorProvider = { provider: "", ts: 0 };
if (!global._statsEmitter) {
  global._statsEmitter = new EventEmitter();
  global._statsEmitter.setMaxListeners(50);
}
if (!global._pendingGroups) global._pendingGroups = new Map();
if (!global._recentRing) global._recentRing = { items: [], initialized: false };
if (!global._connectionMapCache) global._connectionMapCache = { map: {}, ts: 0 };
if (!global._statsEmitTimers) global._statsEmitTimers = { pending: null, update: null };

const pendingRequests = global._pendingRequests;
const lastErrorProvider = global._lastErrorProvider;
const pendingGroups = global._pendingGroups;
const recentRing = global._recentRing;
const connCache = global._connectionMapCache;
const statsEmitTimers = global._statsEmitTimers;

export const statsEmitter = global._statsEmitter;

function scheduleStatsEvent(event, delayMs = 150) {
  const key = event === "update" ? "update" : "pending";
  if (statsEmitTimers[key]) return;
  statsEmitTimers[key] = setTimeout(() => {
    statsEmitTimers[key] = null;
    statsEmitter.emit(event);
  }, delayMs);
  statsEmitTimers[key]?.unref?.();
}

function getLocalDateKey(timestamp) {
  const d = timestamp ? new Date(timestamp) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addToCounter(target, key, values) {
  if (!target[key]) target[key] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
  target[key].requests += values.requests || 1;
  target[key].promptTokens += values.promptTokens || 0;
  target[key].completionTokens += values.completionTokens || 0;
  target[key].cachedTokens += values.cachedTokens || 0;
  target[key].cost += values.cost || 0;
  if (values.meta) Object.assign(target[key], values.meta);
}

function aggregateEntryToDay(day, entry) {
  const promptTokens = entry.tokens?.prompt_tokens || entry.tokens?.input_tokens || 0;
  const completionTokens = entry.tokens?.completion_tokens || entry.tokens?.output_tokens || 0;
  const cachedTokens = entry.tokens?.cached_tokens || entry.tokens?.cache_read_input_tokens || 0;
  const cost = entry.cost || 0;
  const vals = { promptTokens, completionTokens, cachedTokens, cost };

  day.requests = (day.requests || 0) + 1;
  day.promptTokens = (day.promptTokens || 0) + promptTokens;
  day.completionTokens = (day.completionTokens || 0) + completionTokens;
  day.cachedTokens = (day.cachedTokens || 0) + cachedTokens;
  day.cost = (day.cost || 0) + cost;

  day.byProvider ||= {};
  day.byModel ||= {};
  day.byAccount ||= {};
  day.byApiKey ||= {};
  day.byEndpoint ||= {};

  if (entry.provider) addToCounter(day.byProvider, entry.provider, vals);

  const modelKey = entry.provider ? `${entry.model}|${entry.provider}` : entry.model;
  addToCounter(day.byModel, modelKey, { ...vals, meta: { rawModel: entry.model, provider: entry.provider } });

  if (entry.connectionId) {
    // Keyed per model|provider like byModel: keying by connectionId alone
    // collapsed every model on the connection into one bucket whose
    // rawModel meta was whichever model wrote last. The reader splits the
    // first segment back out and still accepts legacy bare-connectionId
    // keys from older daily blobs.
    addToCounter(day.byAccount, `${entry.connectionId}|${entry.model}|${entry.provider || "unknown"}`, { ...vals, meta: { rawModel: entry.model, provider: entry.provider } });
  }

  // m2: rollup keys store the output bucket (mask + sha256-10), never the
  // raw key — and meta carries only the mask. Local (no-key) rows keep
  // their per-model composite form (no secret in either part).
  const apiKeyVal = entry.apiKey && typeof entry.apiKey === "string" ? entry.apiKey : null;
  const akModelKey = apiKeyVal
    ? apiKeyBucketKey(apiKeyVal, entry.model, entry.provider || "unknown")
    : `local-no-key|${entry.model}|${entry.provider || "unknown"}`;
  addToCounter(day.byApiKey, akModelKey, { ...vals, meta: { rawModel: entry.model, provider: entry.provider, apiKeyMasked: maskApiKey(apiKeyVal) } });

  const endpoint = entry.endpoint || "Unknown";
  const epKey = `${endpoint}|${entry.model}|${entry.provider || "unknown"}`;
  addToCounter(day.byEndpoint, epKey, { ...vals, meta: { endpoint, rawModel: entry.model, provider: entry.provider } });
}

function pushToRing(entry) {
  recentRing.items.push(entry);
  if (recentRing.items.length > RING_CAP) {
    recentRing.items = recentRing.items.slice(-RING_CAP);
  }
}

async function getConnectionMapCached() {
  if (Date.now() - connCache.ts < CONN_CACHE_TTL_MS) return connCache.map;
  try {
    // Slim query: the map needs only identity columns. Selecting the data
    // blob + decrypting every row (what getProviderConnections does) cost
    // a full decrypt-all per call — the opt22 M1 fix.
    const db = await getAdapter();
    const rows = db.all(`SELECT id, name, email FROM providerConnections`);
    const map = {};
    for (const c of rows) map[c.id] = c.name || c.email || c.id;
    connCache.map = map;
    connCache.ts = Date.now();
  } catch {}
  return connCache.map;
}

async function ensureRingInitialized() {
  if (recentRing.initialized) return;
  try {
    const db = await getAdapter();
    const rows = db.all(`SELECT timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens, meta FROM usageHistory ORDER BY id DESC LIMIT ?`, [RING_CAP]);
    recentRing.items = rows.reverse().map((r) => {
      const m = parseJson(r.meta, {}) || {};
      return {
        timestamp: r.timestamp, provider: r.provider, model: r.model, connectionId: r.connectionId,
        apiKey: r.apiKey, endpoint: r.endpoint, cost: r.cost, status: r.status,
        tokens: parseJson(r.tokens, {}),
        latencyMs: Number.isFinite(m.latencyMs) ? m.latencyMs : null,
        clientIp: m.clientIp || "unknown", country: m.country || "unknown",
        apiKeyMasked: m.apiKeyMasked || maskApiKey(r.apiKey),
      };
    });
    // Mark initialized only after a successful load: a transient DB error
    // at startup used to leave Recent Requests empty until process restart.
    recentRing.initialized = true;
  } catch {}
}

async function calculateCost(provider, model, tokens) {
  if (!tokens || !provider || !model) return 0;
  try {
    const { getPricingForModel } = await import("./pricingRepo.js");
    const pricing = await getPricingForModel(provider, model);
    if (!pricing) return 0;

    // Delegate the actual math to the single source of truth (avoids the two
    // copies drifting apart — see open-sse/providers/pricing.js for the
    // cache-inclusive prompt_tokens convention this assumes).
    const { calculateCostFromTokens } = await import("open-sse/providers/pricing.js");
    return calculateCostFromTokens(tokens, pricing);
  } catch (e) {
    console.error("Error calculating cost:", e);
    return 0;
  }
}

function adjustPending(counts, key, delta) {
  const count = (counts[key] || 0) + delta;
  if (count > 0) counts[key] = count;
  else delete counts[key];
}

export function getActiveProviders() {
  const providers = new Set();
  for (const group of pendingGroups.values()) {
    if (group.provider) providers.add(group.provider);
  }
  return [...providers];
}

export function trackPendingRequest(model, provider, connectionId, started, error = false) {
  const key = JSON.stringify([connectionId, model, provider]);
  let group = pendingGroups.get(key);
  if (!started) {
    // Legacy callers pair start/stop by account and model, not by handle.
    const finish = group?.requests.values().next().value;
    finish?.(error);
    return;
  }

  if (!group) {
    group = { provider, requests: new Set() };
    pendingGroups.set(key, group);
  }
  const modelKey = provider ? `${model} (${provider})` : model;
  const updateCounts = (delta) => {
    adjustPending(pendingRequests.byModel, modelKey, delta);
    if (connectionId) {
      const counts = pendingRequests.byAccount[connectionId] ??= {};
      adjustPending(counts, modelKey, delta);
      if (!Object.keys(counts).length) delete pendingRequests.byAccount[connectionId];
    }
    scheduleStatsEvent("pending");
  };

  const finish = (failed = false) => {
    if (!group.requests.delete(finish)) return;
    clearTimeout(timer);
    if (failed && provider) {
      lastErrorProvider.provider = provider.toLowerCase();
      lastErrorProvider.ts = Date.now();
      clearTimeout(lastErrorProvider.timer);
      lastErrorProvider.timer = setTimeout(() => scheduleStatsEvent("pending"), ERROR_HIGHLIGHT_MS);
      lastErrorProvider.timer.unref?.();
    }
    updateCounts(-1);
    if (!group.requests.size) {
      pendingGroups.delete(key);
      statsEmitter.emit("activity");
    }
  };
  const timer = setTimeout(finish, PENDING_IDLE_TIMEOUT_MS);
  timer.unref?.();
  group.requests.add(finish);
  updateCounts(1);
  if (group.requests.size === 1) statsEmitter.emit("activity");
  return {
    finish,
    touch() {
      if (group.requests.has(finish)) timer.refresh?.();
    },
  };
}

export async function getActiveRequests() {
  const activeRequests = [];
  const connectionMap = await getConnectionMapCached();

  for (const [connectionId, models] of Object.entries(pendingRequests.byAccount)) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName, count,
        });
      }
    }
  }

  await ensureRingInitialized();
  const seen = new Set();
  const recentRequests = [...recentRing.items]
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .map((e) => {
      const t = e.tokens || {};
      return {
        timestamp: e.timestamp, model: e.model, provider: e.provider || "",
        promptTokens: t.prompt_tokens || t.input_tokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || 0,
        status: e.status || "ok",
        latencyMs: Number.isFinite(e.latencyMs) ? e.latencyMs : null,
        clientIp: e.clientIp || "unknown", country: e.country || "unknown",
        apiKeyMasked: e.apiKeyMasked || maskApiKey(e.apiKey),
      };
    })
    .filter((e) => {
      // No token-count filter: providers that don't report usage (dahl, GLM,
      // Pollinations…) still completed these requests — hiding them made
      // Recent Requests lie. Ring entries are only written on completion.
      const minute = e.timestamp ? e.timestamp.slice(0, 16) : "";
      const key = `${e.model}|${e.provider}|${e.promptTokens}|${e.completionTokens}|${minute}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);

  const errorProvider = (Date.now() - lastErrorProvider.ts < ERROR_HIGHLIGHT_MS) ? lastErrorProvider.provider : "";
  return { activeRequests, recentRequests, errorProvider };
}

export async function saveRequestUsage(entry) {
  try {
    const db = await getAdapter();

    // Normalize the timestamp to ISO-Z and repair garbage values: a
    // non-ISO string breaks every lexicographic range/prune comparison
    // (an unparseable timestamp never prunes), and getLocalDateKey would
    // file the rollup under a "NaN-NaN-NaN" dateKey.
    const parsedTs = entry.timestamp ? new Date(entry.timestamp) : null;
    entry.timestamp = parsedTs && !Number.isNaN(parsedTs.getTime())
      ? parsedTs.toISOString()
      : new Date().toISOString();
    // Presented keys are stored trimmed so hash attribution (exact-match
    // digest) and the bucket key (which trims) agree on one form.
    if (typeof entry.apiKey === "string") entry.apiKey = entry.apiKey.trim() || null;
    // Clamp token counts at the write boundary: a provider reporting
    // negative/NaN usage must not subtract from totals, quotas or cost.
    // The sanitized copy feeds the columns, the JSON blob and the daily
    // rollup alike so the three never diverge.
    if (entry.tokens && typeof entry.tokens === "object") {
      const clean = { ...entry.tokens };
      for (const f of ["prompt_tokens", "input_tokens", "completion_tokens", "output_tokens", "cached_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "total_tokens"]) {
        if (clean[f] !== undefined) {
          const n = Number(clean[f]);
          clean[f] = Number.isFinite(n) && n > 0 ? n : 0;
        }
      }
      entry.tokens = clean;
    }
    // Cost override (G9): modalities whose spend is USD-per-call, not
    // tokens (web search/fetch costPerQuery), have no token price to
    // calculate from — the caller supplies the USD cost directly so cost
    // quotas count it. Token-priced callers omit it and keep the
    // calculated cost exactly as before.
    entry.cost = Number.isFinite(entry.costOverride)
      ? Math.max(0, entry.costOverride)
      : Math.max(0, await calculateCost(entry.provider, entry.model, entry.tokens) || 0);

    const tokens = entry.tokens || {};
    const promptTokens = tokens.prompt_tokens || tokens.input_tokens || 0;
    const completionTokens = tokens.completion_tokens || tokens.output_tokens || 0;

    // Latency rides in the existing meta JSON column (no schema change):
    // callers that know total time pass latencyMs; rows without it keep
    // meta exactly as before and read back as null ("—" in the UI).
    // Spam/abuse attribution rides the same way: client IP + country +
    // masked key (never the full key) in meta, so no migration is needed.
    const storedMeta = { ...(entry.meta || {}) };
    if (entry.clientIp) storedMeta.clientIp = entry.clientIp;
    if (entry.country) storedMeta.country = entry.country;
    if (entry.apiKey) storedMeta.apiKeyMasked = maskApiKey(entry.apiKey);
    // The ring + webhook readers see the same entry object, so stamp the
    // merged meta back on it before it is pushed to the ring below.
    entry.meta = storedMeta;
    if (Number.isFinite(entry.latencyMs)) {
      storedMeta.latencyMs = Math.round(entry.latencyMs);
      entry.latencyMs = storedMeta.latencyMs;
    }

    let inserted = false;

    // All 3 writes (history insert, daily upsert, lifetime counter) in ONE transaction.
    // better-sqlite3 is sync → no JS yield mid-transaction → no race in same process.
    db.transaction(() => {
      // Dedup: a caller-supplied request id wins — two genuinely identical
      // requests in the same millisecond used to collapse to one row under
      // the tuple below. Callers without an id keep the legacy tuple dedup.
      let existing = null;
      if (entry.requestId) {
        existing = db.get(
          `SELECT id, endpoint FROM usageHistory WHERE requestId = ? ORDER BY id DESC LIMIT 1`,
          [entry.requestId]
        );
      } else {
        existing = db.get(
          `SELECT id, endpoint FROM usageHistory
           WHERE timestamp = ?
             AND COALESCE(provider, '') = COALESCE(?, '')
             AND COALESCE(model, '') = COALESCE(?, '')
             AND COALESCE(connectionId, '') = COALESCE(?, '')
             AND COALESCE(apiKey, '') = COALESCE(?, '')
             AND promptTokens = ?
             AND completionTokens = ?
           ORDER BY id DESC LIMIT 1`,
          [
            entry.timestamp, entry.provider || null, entry.model || null,
            entry.connectionId || null, entry.apiKey || null,
            promptTokens, completionTokens,
          ]
        );
      }

      if (existing) {
        if (!existing.endpoint && entry.endpoint) {
          db.run(`UPDATE usageHistory SET endpoint = ? WHERE id = ?`, [entry.endpoint, existing.id]);
        }
        return;
      }

      db.run(
        `INSERT INTO usageHistory(timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, requestId) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.timestamp, entry.provider || null, entry.model || null,
          entry.connectionId || null, entry.apiKey || null, entry.endpoint || null,
          promptTokens, completionTokens, entry.cost || 0, entry.status || "ok",
          // G9: callers may attach accrual metadata (e.g. estimated vs
          // reported vs cost-only) so a usage row says HOW it was
          // counted; previously meta was always {}. Absent meta still
          // stores {} exactly as before.
          stringifyJson(tokens), stringifyJson(storedMeta), entry.requestId || null,
        ]
      );

      const dateKey = getLocalDateKey(entry.timestamp);
      const row = db.get(`SELECT data FROM usageDaily WHERE dateKey = ?`, [dateKey]);
      const day = row ? parseJson(row.data, {}) : {
        requests: 0, promptTokens: 0, completionTokens: 0, cost: 0,
        byProvider: {}, byModel: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
      };
      aggregateEntryToDay(day, entry);
      db.run(`INSERT INTO usageDaily(dateKey, data) VALUES(?, ?) ON CONFLICT(dateKey) DO UPDATE SET data = excluded.data`, [dateKey, stringifyJson(day)]);

      // Atomic counter increment in same transaction
      const cur = db.get(`SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'`);
      const next = (cur ? parseInt(cur.value, 10) : 0) + 1;
      db.run(`INSERT INTO _meta(key, value) VALUES('totalRequestsLifetime', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [String(next)]);
      inserted = true;
    });

    if (inserted) {
      pushToRing(entry);
      scheduleStatsEvent("update", 250);
      // Structured webhook event (P3-30): off by default, fire-and-forget,
      // never the raw key — only the masked form the usage API already
      // exposes. Covers chat, embeddings, image, systemone and every
      // other handler that persists through saveRequestUsage.
      emitUsageWebhook({
        provider: entry.provider,
        model: entry.model,
        connectionId: entry.connectionId || null,
        apiKeyMasked: maskApiKeyForWebhook(entry.apiKey),
        endpoint: entry.endpoint || null,
        promptTokens,
        completionTokens,
        cost: entry.cost || 0,
        status: entry.status || "ok",
        requestId: entry.requestId || null,
      });
    }
  } catch (e) {
    console.error("Failed to save usage stats:", e);
  }
}

export async function getUsageHistory(filter = {}) {
  const db = await getAdapter();
  const conds = [];
  const params = [];

  if (filter.provider) { conds.push("provider = ?"); params.push(filter.provider); }
  if (filter.model) { conds.push("model = ?"); params.push(filter.model); }
  if (filter.requestId) { conds.push("requestId = ?"); params.push(filter.requestId); }
  if (filter.startDate) { conds.push("timestamp >= ?"); params.push(new Date(filter.startDate).toISOString()); }
  if (filter.endDate) { conds.push("timestamp <= ?"); params.push(new Date(filter.endDate).toISOString()); }

  // m8: an unfiltered call used to dump the whole table. Default cap keeps
  // the export safe; pass filter.limit explicitly for a larger window.
  const limit = Math.min(10000, Math.max(1, Math.floor(Number(filter.limit)) || 1000));
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.all(`SELECT timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens, meta FROM usageHistory ${where} ORDER BY id ASC LIMIT ?`, [...params, limit]);

  return rows.map((r) => ({
    timestamp: r.timestamp, provider: r.provider, model: r.model,
    connectionId: r.connectionId, apiKeyMasked: maskApiKey(r.apiKey), endpoint: r.endpoint,
    cost: r.cost, status: r.status, tokens: parseJson(r.tokens, {}),
    // Spam/abuse attribution from the row's meta (rows recorded before
    // this feature read as "unknown"). Masked key only — never raw.
    clientIp: (parseJson(r.meta, {}) || {}).clientIp || "unknown",
    country: (parseJson(r.meta, {}) || {}).country || "unknown",
  }));
}

// Per-key usage breakdown (G14): totals + breakdowns by model, provider
// and endpoint for one key (rawKey) or for all keys (rawKey null).
// The raw key value is used only as a WHERE filter; callers must mask it
// before returning anything (see the by-key route, which returns only
// masked keys, key ids and names).
export async function getKeyUsageBreakdown({ rawKey = null, startDate = null, endDate = null } = {}) {
  const db = await getAdapter();
  const conds = [];
  const params = [];
  if (rawKey) { conds.push("apiKey = ?"); params.push(rawKey); }
  if (startDate) { conds.push("timestamp >= ?"); params.push(new Date(startDate).toISOString()); }
  if (endDate) { conds.push("timestamp <= ?"); params.push(new Date(endDate).toISOString()); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";

  // Hashed stored key (audit item 3): usageHistory.apiKey holds the
  // PLAINTEXT key the client presented, but the by-key route resolves a
  // keyId to the stored value — now a `sha256:...` hash. `WHERE apiKey = ?`
  // would match nothing and the breakdown would read 0 (same bug class
  // keyQuotaRepo already handles). Aggregate in SQL grouped by the
  // distinct presented key first, so JS only hashes once per distinct
  // key/combo instead of scanning every row.
  if (rawKey && isHashedApiKey(rawKey)) {
    const dateConds = [];
    const dateParams = [];
    if (startDate) { dateConds.push("timestamp >= ?"); dateParams.push(new Date(startDate).toISOString()); }
    if (endDate) { dateConds.push("timestamp <= ?"); dateParams.push(new Date(endDate).toISOString()); }
    const dateWhere = dateConds.length ? `WHERE ${dateConds.join(" AND ")}` : "";
    const grouped = db.all(
      `SELECT apiKey, provider, model, endpoint, COUNT(*) AS requests,
         COALESCE(SUM(COALESCE(promptTokens, 0)), 0) AS promptTokens,
         COALESCE(SUM(COALESCE(completionTokens, 0)), 0) AS completionTokens,
         COALESCE(SUM(COALESCE(cost, 0)), 0) AS cost
       FROM usageHistory ${dateWhere} GROUP BY apiKey, provider, model, endpoint`,
      dateParams
    );
    const matchCache = new Map();
    const matches = (presented) => {
      if (!presented || typeof presented !== "string") return false;
      if (!matchCache.has(presented)) {
        const t = presented.trim();
        matchCache.set(presented, presented === rawKey || hashApiKey(presented) === rawKey || (t !== presented && hashApiKey(t) === rawKey));
      }
      return matchCache.get(presented);
    };
    const totals = { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
    const modelMap = new Map(); const providerMap = new Map(); const endpointMap = new Map();
    const bump = (map, key, init, r) => {
      if (!map.has(key)) map.set(key, { ...init, requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 });
      const e = map.get(key);
      e.requests += r.requests || 0; e.promptTokens += r.promptTokens || 0;
      e.completionTokens += r.completionTokens || 0; e.cost += r.cost || 0;
    };
    for (const r of grouped) {
      if (!matches(r.apiKey)) continue;
      totals.requests += r.requests || 0; totals.promptTokens += r.promptTokens || 0;
      totals.completionTokens += r.completionTokens || 0; totals.cost += r.cost || 0;
      bump(modelMap, JSON.stringify([r.provider, r.model]), { provider: r.provider, model: r.model }, r);
      bump(providerMap, JSON.stringify([r.provider]), { provider: r.provider }, r);
      bump(endpointMap, JSON.stringify([r.endpoint]), { endpoint: r.endpoint }, r);
    }
    const byRequestsDesc = (a, b) => b.requests - a.requests;
    return {
      totals,
      byModel: [...modelMap.values()].sort(byRequestsDesc),
      byProvider: [...providerMap.values()].sort(byRequestsDesc),
      byEndpoint: [...endpointMap.values()].sort(byRequestsDesc),
    };
  }

  const totals = db.get(
    `SELECT COUNT(*) AS requests,
       COALESCE(SUM(COALESCE(promptTokens, 0)), 0) AS promptTokens,
       COALESCE(SUM(COALESCE(completionTokens, 0)), 0) AS completionTokens,
       COALESCE(SUM(COALESCE(cost, 0)), 0) AS cost
     FROM usageHistory ${where}`,
    params
  );
  const byModel = db.all(
    `SELECT provider, model, COUNT(*) AS requests,
       COALESCE(SUM(COALESCE(promptTokens, 0)), 0) AS promptTokens,
       COALESCE(SUM(COALESCE(completionTokens, 0)), 0) AS completionTokens,
       COALESCE(SUM(COALESCE(cost, 0)), 0) AS cost
     FROM usageHistory ${where} GROUP BY provider, model ORDER BY requests DESC`,
    params
  );
  const byProvider = db.all(
    `SELECT provider, COUNT(*) AS requests,
       COALESCE(SUM(COALESCE(promptTokens, 0)), 0) AS promptTokens,
       COALESCE(SUM(COALESCE(completionTokens, 0)), 0) AS completionTokens,
       COALESCE(SUM(COALESCE(cost, 0)), 0) AS cost
     FROM usageHistory ${where} GROUP BY provider ORDER BY requests DESC`,
    params
  );
  const byEndpoint = db.all(
    `SELECT endpoint, COUNT(*) AS requests,
       COALESCE(SUM(COALESCE(promptTokens, 0)), 0) AS promptTokens,
       COALESCE(SUM(COALESCE(completionTokens, 0)), 0) AS completionTokens,
       COALESCE(SUM(COALESCE(cost, 0)), 0) AS cost
     FROM usageHistory ${where} GROUP BY endpoint ORDER BY requests DESC`,
    params
  );
  return { totals, byModel, byProvider, byEndpoint };
}

// Scoped usage view (P3-26): one key holder sees ONLY their own rows.
// Rows are matched on the raw key value (usageHistory.apiKey stores it),
// newest first; the key value itself is never echoed back.
export async function getKeyUsagePage(rawKey, { limit = 50, offset = 0 } = {}) {
  const db = await getAdapter();
  const lim = Math.min(200, Math.max(1, Math.floor(Number(limit)) || 50));
  const off = Math.max(0, Math.floor(Number(offset)) || 0);
  const totals = db.get(
    `SELECT COUNT(*) AS count,
       COALESCE(SUM(COALESCE(promptTokens, 0)), 0) AS promptTokens,
       COALESCE(SUM(COALESCE(completionTokens, 0)), 0) AS completionTokens,
       COALESCE(SUM(COALESCE(cost, 0)), 0) AS cost
     FROM usageHistory WHERE apiKey = ?`,
    [rawKey]
  );
  const rows = db.all(
    `SELECT timestamp, provider, model, connectionId, endpoint,
       promptTokens, completionTokens, cost, status
     FROM usageHistory WHERE apiKey = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
    [rawKey, lim, off]
  );
  return {
    totals: {
      count: Number(totals?.count) || 0,
      promptTokens: Number(totals?.promptTokens) || 0,
      completionTokens: Number(totals?.completionTokens) || 0,
      cost: Number(totals?.cost) || 0,
    },
    rows: rows.map((r) => ({
      timestamp: r.timestamp, provider: r.provider, model: r.model,
      connectionId: r.connectionId, endpoint: r.endpoint,
      promptTokens: r.promptTokens || 0, completionTokens: r.completionTokens || 0,
      cost: r.cost || 0, status: r.status,
    })),
    limit: lim,
    offset: off,
  };
}

function loadDaysInRange(adapter, maxDays) {
  if (maxDays == null) {
    return adapter.all(`SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC`);
  }
  const today = new Date();
  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - maxDays + 1);
  const cutoffKey = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;
  return adapter.all(`SELECT dateKey, data FROM usageDaily WHERE dateKey >= ? ORDER BY dateKey ASC`, [cutoffKey]);
}

// period: today | 24h | 7d | 30d | month | 60d | all | custom (custom needs
// range = { startKey, endKey } as local YYYY-MM-DD keys, inclusive;
// month = current calendar month to date, from the 1st of this month)
export async function getUsageStats(period = "all", range = null) {
  const db = await getAdapter();

  const [{ getApiKeys }, { getProviderNodes }] = await Promise.all([
    import("./apiKeysRepo.js"),
    import("./nodesRepo.js"),
  ]);

  // M1: the id→name map comes from the slim 30s-cached helper, not from an
  // unfiltered getProviderConnections() (SELECT * + per-row decrypt over
  // all connections on every stats call). Same fallback as before.
  const connectionMap = await getConnectionMapCached();

  const providerNodeNameMap = {};
  try {
    const nodes = await getProviderNodes();
    for (const n of nodes) if (n.id && n.name) providerNodeNameMap[n.id] = n.name;
  } catch {}

  let allApiKeys = [];
  try { allApiKeys = await getApiKeys(); } catch {}
  const apiKeyMap = {};
  for (const k of allApiKeys) {
    if (k.key) apiKeyMap[k.key.trim()] = { name: k.name, id: k.id, createdAt: k.createdAt };
  }

  // Reverse lookup for bucket-form rollup keys (m2): a stored bucket key
  // carries only mask + sha256-10 of the PRESENTED key. apiKeys.key is now
  // stored hashed (`sha256:<prefix>:<last4>:<digest>`, digest = sha256 of
  // the presented key), so the bucket digest is the stored digest's first
  // 10 chars — hashing the stored value again (the old code) never matched
  // and every migrated key lost its name in stats. Legacy plaintext rows
  // keep the direct hash.
  const bucketHashNameMap = {};
  for (const [storedKey, info] of Object.entries(apiKeyMap)) {
    const parsed = parseHashedApiKey(storedKey);
    const digest10 = parsed
      ? parsed.digest.slice(0, 10)
      : createHash("sha256").update(storedKey.trim()).digest("hex").slice(0, 10);
    bucketHashNameMap[digest10] = info.name;
  }
  // Presented (plaintext) key → key record, across both stored forms.
  const keyInfoForPresented = (presented) => {
    if (!presented || typeof presented !== "string") return null;
    const t = presented.trim();
    return apiKeyMap[t] || apiKeyMap[hashApiKey(t)] || null;
  };

  // recentRequests from live history (last 100 entries enough for 20 deduped)
  const recentRows = db.all(`SELECT timestamp, provider, model, apiKey, tokens, status, meta FROM usageHistory ORDER BY id DESC LIMIT 100`);
  const seen = new Set();
  const recentRequests = recentRows
    .map((r) => {
      const t = parseJson(r.tokens, {}) || {};
      const m = parseJson(r.meta, {}) || {};
      return {
        timestamp: r.timestamp, model: r.model, provider: r.provider || "",
        promptTokens: t.prompt_tokens || t.input_tokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || 0,
        cachedTokens: t.cached_tokens || t.cache_read_input_tokens || 0,
        status: r.status || "ok",
        latencyMs: Number.isFinite(m.latencyMs) ? m.latencyMs : null,
        clientIp: m.clientIp || "unknown", country: m.country || "unknown",
        apiKeyMasked: m.apiKeyMasked || maskApiKey(r.apiKey),
      };
    })
    .filter((e) => {
      // Same as getActiveRequests: keep zero-token rows — those providers
      // simply don't report token usage; the request still happened.
      const minute = e.timestamp ? e.timestamp.slice(0, 16) : "";
      const key = `${e.model}|${e.provider}|${e.promptTokens}|${e.completionTokens}|${minute}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);

  const stats = {
    totalRequests: 0,
    totalPromptTokens: 0, totalCompletionTokens: 0, totalCachedTokens: 0, totalCost: 0,
    byProvider: {}, byModel: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
    last10Minutes: [],
    pending: pendingRequests,
    activeRequests: [],
    recentRequests,
    errorProvider: (Date.now() - lastErrorProvider.ts < ERROR_HIGHLIGHT_MS) ? lastErrorProvider.provider : "",
  };

  // Active requests
  for (const [connectionId, models] of Object.entries(pendingRequests.byAccount)) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        stats.activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName, count,
        });
      }
    }
  }

  // last10Minutes — query 10min window
  const now = new Date();
  const currentMinuteStart = new Date(Math.floor(now.getTime() / 60000) * 60000);
  const tenMinutesAgo = new Date(currentMinuteStart.getTime() - 9 * 60 * 1000);
  const bucketMap = {};
  for (let i = 0; i < 10; i++) {
    const ts = currentMinuteStart.getTime() - (9 - i) * 60 * 1000;
    bucketMap[ts] = { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
    stats.last10Minutes.push(bucketMap[ts]);
  }
  const recent10 = db.all(
    `SELECT timestamp, promptTokens, completionTokens, cost FROM usageHistory WHERE timestamp >= ? AND timestamp <= ?`,
    [tenMinutesAgo.toISOString(), now.toISOString()]
  );
  for (const r of recent10) {
    const tt = new Date(r.timestamp).getTime();
    const minuteStart = Math.floor(tt / 60000) * 60000;
    if (bucketMap[minuteStart]) {
      bucketMap[minuteStart].requests++;
      bucketMap[minuteStart].promptTokens += r.promptTokens || 0;
      bucketMap[minuteStart].completionTokens += r.completionTokens || 0;
      bucketMap[minuteStart].cost += r.cost || 0;
    }
  }

  const useDailySummary = period !== "24h" && period !== "today";

  if (useDailySummary) {
    const periodDays = { "7d": 7, "30d": 30, "60d": 60 };
    const maxDays = periodDays[period] || null;
    // Custom range reads whole-day rollups between the two date keys.
    // Month reads whole-day rollups from the 1st of the current month.
    const monthStartKey = (() => {
      const n = new Date();
      return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-01`;
    })();
    const dayRows = period === "custom" && range?.startKey && range?.endKey
      ? db.all(`SELECT dateKey, data FROM usageDaily WHERE dateKey >= ? AND dateKey <= ? ORDER BY dateKey ASC`, [range.startKey, range.endKey])
      : period === "month"
        ? db.all(`SELECT dateKey, data FROM usageDaily WHERE dateKey >= ? ORDER BY dateKey ASC`, [monthStartKey])
        : loadDaysInRange(db, maxDays);

    for (const dr of dayRows) {
      const dateKey = dr.dateKey;
      const day = parseJson(dr.data, {});
      stats.totalPromptTokens += day.promptTokens || 0;
      stats.totalCompletionTokens += day.completionTokens || 0;
      stats.totalCachedTokens += day.cachedTokens || 0;
      stats.totalCost += day.cost || 0;
      stats.totalRequests += day.requests || 0;
      // m7: totals come from day.requests, not byProvider sums — a row with
      // no provider still counts in day.requests but never lands in
      // byProvider, so the old reduce silently dropped provider-less rows.

      for (const [prov, p] of Object.entries(day.byProvider || {})) {
        if (!stats.byProvider[prov]) stats.byProvider[prov] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
        stats.byProvider[prov].requests += p.requests || 0;
        stats.byProvider[prov].promptTokens += p.promptTokens || 0;
        stats.byProvider[prov].completionTokens += p.completionTokens || 0;
        stats.byProvider[prov].cachedTokens += p.cachedTokens || 0;
        stats.byProvider[prov].cost += p.cost || 0;
      }

      for (const [mk, m] of Object.entries(day.byModel || {})) {
        const rawModel = m.rawModel || mk.split("|")[0];
        const provider = m.provider || mk.split("|")[1] || "";
        const statsKey = provider ? `${rawModel} (${provider})` : rawModel;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byModel[statsKey]) {
          stats.byModel[statsKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, providerRaw: provider, lastUsed: dateKey };
        }
        stats.byModel[statsKey].requests += m.requests || 0;
        stats.byModel[statsKey].promptTokens += m.promptTokens || 0;
        stats.byModel[statsKey].completionTokens += m.completionTokens || 0;
        stats.byModel[statsKey].cachedTokens += m.cachedTokens || 0;
        stats.byModel[statsKey].cost += m.cost || 0;
        if (dateKey > (stats.byModel[statsKey].lastUsed || "")) stats.byModel[statsKey].lastUsed = dateKey;
      }

      for (const [acctKey, a] of Object.entries(day.byAccount || {})) {
        // New blobs key byAccount as connectionId|model|provider; legacy
        // blobs used the bare connectionId. First segment is the id either
        // way (connection ids never contain "|").
        const connId = acctKey.split("|")[0];
        const accountName = connectionMap[connId] || `Account ${connId}...`;
        const rawModel = a.rawModel || "";
        const provider = a.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const accountKey = `${rawModel} (${provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, providerRaw: provider, connectionId: connId, accountName, lastUsed: dateKey };
        }
        stats.byAccount[accountKey].requests += a.requests || 0;
        stats.byAccount[accountKey].promptTokens += a.promptTokens || 0;
        stats.byAccount[accountKey].completionTokens += a.completionTokens || 0;
        stats.byAccount[accountKey].cachedTokens += a.cachedTokens || 0;
        stats.byAccount[accountKey].cost += a.cost || 0;
        if (dateKey > (stats.byAccount[accountKey].lastUsed || "")) stats.byAccount[accountKey].lastUsed = dateKey;
      }

      for (const [akKey, ak] of Object.entries(day.byApiKey || {})) {
        const rawModel = ak.rawModel || "";
        const provider = ak.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        // Stored keys come in two forms: bucket form (m2: mask#hash|model|
        // provider, no secret) and legacy raw composites (pre-m2 blobs,
        // converted by the one-time rewrite). Both resolve to the SAME
        // output bucket — a raw composite is never echoed into the payload.
        const firstSeg = akKey.split("|")[0];
        const isBucket = /^.{1,8}\*\*\*.{0,4}#[0-9a-f]{10}$/.test(firstSeg);
        let apiKeyMasked, keyName, apiKeyKey, outKey;
        if (isBucket) {
          apiKeyMasked = firstSeg.split("#")[0];
          keyName = bucketHashNameMap[firstSeg.split("#")[1]] || apiKeyMasked;
          apiKeyKey = apiKeyMasked;
          outKey = akKey;
        } else {
          const apiKeyVal = (ak.apiKey && typeof ak.apiKey === "string" ? ak.apiKey.trim() : null)
            || (firstSeg && firstSeg !== "local-no-key" ? firstSeg : null);
          const keyInfo = apiKeyVal ? keyInfoForPresented(apiKeyVal) : null;
          apiKeyMasked = apiKeyVal ? maskApiKey(apiKeyVal) : (ak.apiKeyMasked || null);
          keyName = keyInfo?.name || (apiKeyVal ? (apiKeyMasked || apiKeyVal.slice(0, 8) + "...") : "Local (No API Key)");
          apiKeyKey = apiKeyMasked || "local-no-key";
          outKey = apiKeyVal ? apiKeyBucketKey(apiKeyVal, rawModel, provider || "unknown") : akKey;
        }
        if (!stats.byApiKey[outKey]) {
          stats.byApiKey[outKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, providerRaw: provider, apiKeyMasked, keyName, apiKeyKey, lastUsed: dateKey };
        }
        stats.byApiKey[outKey].requests += ak.requests || 0;
        stats.byApiKey[outKey].promptTokens += ak.promptTokens || 0;
        stats.byApiKey[outKey].completionTokens += ak.completionTokens || 0;
        stats.byApiKey[outKey].cachedTokens += ak.cachedTokens || 0;
        stats.byApiKey[outKey].cost += ak.cost || 0;
        if (dateKey > (stats.byApiKey[outKey].lastUsed || "")) stats.byApiKey[outKey].lastUsed = dateKey;
      }

      for (const [epKey, ep] of Object.entries(day.byEndpoint || {})) {
        const endpoint = ep.endpoint || epKey.split("|")[0] || "Unknown";
        const rawModel = ep.rawModel || "";
        const provider = ep.provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byEndpoint[epKey]) {
          stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel, provider: providerDisplayName, providerRaw: provider, lastUsed: dateKey };
        }
        stats.byEndpoint[epKey].requests += ep.requests || 0;
        stats.byEndpoint[epKey].promptTokens += ep.promptTokens || 0;
        stats.byEndpoint[epKey].completionTokens += ep.completionTokens || 0;
        stats.byEndpoint[epKey].cachedTokens += ep.cachedTokens || 0;
        stats.byEndpoint[epKey].cost += ep.cost || 0;
        if (dateKey > (stats.byEndpoint[epKey].lastUsed || "")) stats.byEndpoint[epKey].lastUsed = dateKey;
      }
    }

    // Overlay precise lastUsed timestamps from history.
    // ponytail: overlay scans only a recent window; entries older than that keep
    // day-level lastUsed from usageDaily. Upgrade to a materialized per-key
    // MAX(timestamp) table if exact old timestamps ever matter.
    const OVERLAY_WINDOW_MS = 2 * 86400000;
    const overlayCutoff = Math.max(
      maxDays ? Date.now() - maxDays * 86400000 : 0,
      Date.now() - OVERLAY_WINDOW_MS
    );
    const histRows = db.all(
      `SELECT timestamp, provider, model, connectionId, apiKey, endpoint FROM usageHistory WHERE timestamp >= ?`,
      [new Date(overlayCutoff).toISOString()]
    );
    const bucketCache = new Map();
    for (const e of histRows) {
      const ts = e.timestamp;
      const modelKey = e.provider ? `${e.model} (${e.provider})` : e.model;
      if (stats.byModel[modelKey] && new Date(ts) > new Date(stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = ts;

      if (e.connectionId) {
        const accountName = connectionMap[e.connectionId] || `Account ${e.connectionId}...`;
        const accountKey = `${e.model} (${e.provider} - ${accountName})`;
        if (stats.byAccount[accountKey] && new Date(ts) > new Date(stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = ts;
      }

      // Cache the sha256 bucket per distinct key/model/provider — hashing
      // every row of a busy 2-day window was the overlay's main cost.
      const cacheKey = `${e.apiKey || ""}|${e.model}|${e.provider || "unknown"}`;
      let apiKeyKey = bucketCache.get(cacheKey);
      if (!apiKeyKey) {
        apiKeyKey = (e.apiKey && typeof e.apiKey === "string")
          ? apiKeyBucketKey(e.apiKey, e.model, e.provider || "unknown")
          : `local-no-key|${e.model}|${e.provider || "unknown"}`;
        bucketCache.set(cacheKey, apiKeyKey);
      }
      if (stats.byApiKey[apiKeyKey] && new Date(ts) > new Date(stats.byApiKey[apiKeyKey].lastUsed)) stats.byApiKey[apiKeyKey].lastUsed = ts;

      const endpoint = e.endpoint || "Unknown";
      const endpointKey = `${endpoint}|${e.model}|${e.provider || "unknown"}`;
      if (stats.byEndpoint[endpointKey] && new Date(ts) > new Date(stats.byEndpoint[endpointKey].lastUsed)) stats.byEndpoint[endpointKey].lastUsed = ts;
    }
  } else {
    // 24h / today: live history
    let cutoff;
    if (period === "today") {
      // UTC day, consistent with usageDaily rollups and daily caps.
      // Server-local midnight (box may run UTC+8) emptied "Today"
      // hours before the user's day ended.
      const now = new Date();
      cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
    } else {
      cutoff = new Date(Date.now() - PERIOD_MS["24h"]).toISOString();
    }
    const filtered = db.all(
      `SELECT timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, tokens FROM usageHistory WHERE timestamp >= ?`,
      [cutoff]
    );

    for (const r of filtered) {
      const tokens = parseJson(r.tokens, {}) || {};
      const promptTokens = tokens.prompt_tokens || tokens.input_tokens || r.promptTokens || 0;
      const completionTokens = tokens.completion_tokens || tokens.output_tokens || r.completionTokens || 0;
      const cachedTokens = tokens.cached_tokens || tokens.cache_read_input_tokens || 0;
      const entryCost = r.cost || 0;
      const providerDisplayName = providerNodeNameMap[r.provider] || r.provider;

      stats.totalPromptTokens += promptTokens;
      stats.totalCompletionTokens += completionTokens;
      stats.totalCachedTokens += cachedTokens;
      stats.totalCost += entryCost;
      stats.totalRequests++;

      // Provider-less rows count in totals but not byProvider — same rule
      // as the daily-rollup path (the old code bucketed them under the
      // literal key "null"/"undefined" only in 24h/today views).
      if (r.provider) {
        if (!stats.byProvider[r.provider]) stats.byProvider[r.provider] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
        stats.byProvider[r.provider].requests++;
        stats.byProvider[r.provider].promptTokens += promptTokens;
        stats.byProvider[r.provider].completionTokens += completionTokens;
        stats.byProvider[r.provider].cachedTokens += cachedTokens;
        stats.byProvider[r.provider].cost += entryCost;
      }

      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      if (!stats.byModel[modelKey]) {
        stats.byModel[modelKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, providerRaw: r.provider, lastUsed: r.timestamp };
      }
      stats.byModel[modelKey].requests++;
      stats.byModel[modelKey].promptTokens += promptTokens;
      stats.byModel[modelKey].completionTokens += completionTokens;
      stats.byModel[modelKey].cachedTokens += cachedTokens;
      stats.byModel[modelKey].cost += entryCost;
      if (new Date(r.timestamp) > new Date(stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = r.timestamp;

      if (r.connectionId) {
        const accountName = connectionMap[r.connectionId] || `Account ${r.connectionId}...`;
        const accountKey = `${r.model} (${r.provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, providerRaw: r.provider, connectionId: r.connectionId, accountName, lastUsed: r.timestamp };
        }
        stats.byAccount[accountKey].requests++;
        stats.byAccount[accountKey].promptTokens += promptTokens;
        stats.byAccount[accountKey].completionTokens += completionTokens;
        stats.byAccount[accountKey].cachedTokens += cachedTokens;
        stats.byAccount[accountKey].cost += entryCost;
        if (new Date(r.timestamp) > new Date(stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = r.timestamp;
      }

      if (r.apiKey && typeof r.apiKey === "string") {
        const apiKeyVal = r.apiKey.trim();
        const keyInfo = keyInfoForPresented(apiKeyVal);
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = keyInfo?.name || apiKeyMasked || r.apiKey.slice(0, 8) + "...";
        // Bucket by mask + hash of the full key (see apiKeyBucketKey): every
        // real key keeps its own bucket, but the secret never enters the payload.
        const akKey = apiKeyBucketKey(r.apiKey, r.model, r.provider || "unknown");
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, providerRaw: r.provider, apiKeyMasked, keyName, apiKeyKey: apiKeyMasked, lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey[akKey];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      } else {
        // m7: local rows use the SAME split shape as the daily path
        // (local-no-key|model|provider) instead of one collapsed bucket —
        // the grouped table still merges them by keyName, and the lastUsed
        // overlay (which already uses the split form) now matches.
        const localKey = `local-no-key|${r.model}|${r.provider || "unknown"}`;
        if (!stats.byApiKey[localKey]) {
          stats.byApiKey[localKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, providerRaw: r.provider, apiKeyMasked: null, keyName: "Local (No API Key)", apiKeyKey: "local-no-key", lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey[localKey];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (new Date(r.timestamp) > new Date(ake.lastUsed)) ake.lastUsed = r.timestamp;
      }

      const endpoint = r.endpoint || "Unknown";
      const epKey = `${endpoint}|${r.model}|${r.provider || "unknown"}`;
      if (!stats.byEndpoint[epKey]) {
        stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel: r.model, provider: providerDisplayName, providerRaw: r.provider, lastUsed: r.timestamp };
      }
      const epe = stats.byEndpoint[epKey];
      epe.requests++; epe.promptTokens += promptTokens; epe.completionTokens += completionTokens; epe.cachedTokens += cachedTokens; epe.cost += entryCost;
      if (new Date(r.timestamp) > new Date(epe.lastUsed)) epe.lastUsed = r.timestamp;
    }
  }

  // m7: totalRequests is accumulated per path above (day.requests for
  // daily views, row counts for live views) — not derived from byProvider.
  return stats;
}

export async function getChartData(period = "7d") {
  const db = await getAdapter();
  const now = Date.now();

  if (period === "today") {
    const bucketCount = 24;
    const bucketMs = 3600000;
    const nowDate = new Date();
    const startTime = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
    const endTime = startTime + bucketCount * bucketMs;
    const labelFn = (ts) => new Date(ts).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
    const buckets = Array.from({ length: bucketCount }, (_, i) => ({ label: labelFn(startTime + i * bucketMs), tokens: 0, cost: 0, requests: 0, cached: 0, completion: 0 }));

    const rows = db.all(
      `SELECT timestamp, promptTokens, completionTokens, cost, tokens FROM usageHistory WHERE timestamp >= ?`,
      [new Date(startTime).toISOString()]
    );
    for (const r of rows) {
      const t = new Date(r.timestamp).getTime();
      if (t < startTime || t >= endTime) continue;
      const idx = Math.floor((t - startTime) / bucketMs);
      if (idx >= 0 && idx < bucketCount) {
        buckets[idx].tokens += (r.promptTokens || 0) + (r.completionTokens || 0);
        buckets[idx].cost += r.cost || 0;
        buckets[idx].requests += 1;
        // opt41: cached lives only in the JSON tokens blob (same keys the
        // stats path uses); completion mirrors the column the tokens sum uses.
        const tk = parseJson(r.tokens, {}) || {};
        buckets[idx].cached += tk.cached_tokens || tk.cache_read_input_tokens || 0;
        buckets[idx].completion += r.completionTokens || 0;
      }
    }
    // opt42: return all 24 buckets, NOT sliced to the current hour. Slicing
    // left a single bucket during the first hour of the server day, and the
    // Sparkline length<2 guard then blanked all five cards (00:00-00:59
    // server time = 23:00-23:59 WIB prime time). Future hours read as zero
    // until data arrives — the same convention the 24h/7d paths already use
    // for empty buckets.
    return buckets;
  }

  if (period === "24h") {
    const bucketCount = 24;
    const bucketMs = 3600000;
    const labelFn = (ts) => new Date(ts).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
    const startTime = now - bucketCount * bucketMs;
    const buckets = Array.from({ length: bucketCount }, (_, i) => ({ label: labelFn(startTime + i * bucketMs), tokens: 0, cost: 0, requests: 0, cached: 0, completion: 0 }));

    const rows = db.all(
      `SELECT timestamp, promptTokens, completionTokens, cost, tokens FROM usageHistory WHERE timestamp >= ?`,
      [new Date(startTime).toISOString()]
    );
    for (const r of rows) {
      const t = new Date(r.timestamp).getTime();
      if (t < startTime || t > now) continue;
      const idx = Math.min(Math.floor((t - startTime) / bucketMs), bucketCount - 1);
      buckets[idx].tokens += (r.promptTokens || 0) + (r.completionTokens || 0);
      buckets[idx].cost += r.cost || 0;
      buckets[idx].requests += 1;
      // opt41: same cached/completion extraction as the "today" path above.
      const tk = parseJson(r.tokens, {}) || {};
      buckets[idx].cached += tk.cached_tokens || tk.cache_read_input_tokens || 0;
      buckets[idx].completion += r.completionTokens || 0;
    }
    return buckets;
  }

  const labelFn = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

  if (period === "all") {
    const dayRows = loadDaysInRange(db, null);
    if (!dayRows.length) return [];
    const dayMap = {};
    for (const r of dayRows) dayMap[r.dateKey] = parseJson(r.data, {});

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let earliest = new Date(dayRows[0].dateKey + "T00:00:00");
    // Bound the series: one corrupt/ancient dateKey (e.g. year 0001) would
    // otherwise materialize hundreds of thousands of empty buckets.
    const MAX_CHART_DAYS = 3660;
    if (Number.isNaN(earliest.getTime()) || (today - earliest) / 86400000 >= MAX_CHART_DAYS) {
      earliest = new Date(today.getTime() - (MAX_CHART_DAYS - 1) * 86400000);
      earliest.setHours(0, 0, 0, 0);
    }
    const diffDays = Math.max(1, Math.round((today - earliest) / 86400000) + 1);

    return Array.from({ length: diffDays }, (_, i) => {
      const d = new Date(earliest);
      d.setDate(d.getDate() + i);
      const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const dayData = dayMap[dateKey];
      return {
        label: labelFn(d),
        tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
        cost: dayData ? (dayData.cost || 0) : 0,
        requests: dayData ? (dayData.requests || 0) : 0,
        // opt41: daily rollups already store cached/completion separately.
        cached: dayData ? (dayData.cachedTokens || 0) : 0,
        completion: dayData ? (dayData.completionTokens || 0) : 0,
      };
    });
  }

  // Month-to-date: one bucket per elapsed day of the current month.
  const bucketCount = period === "7d" ? 7 : period === "30d" ? 30 : period === "month" ? new Date().getDate() : 60;
  const today = new Date();

  // Build map of dateKey → day data
  const dayRows = loadDaysInRange(db, bucketCount);
  const dayMap = {};
  for (const r of dayRows) dayMap[r.dateKey] = parseJson(r.data, {});

  return Array.from({ length: bucketCount }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (bucketCount - 1 - i));
    const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const dayData = dayMap[dateKey];
    return {
      label: labelFn(d),
      tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
      cost: dayData ? (dayData.cost || 0) : 0,
      requests: dayData ? (dayData.requests || 0) : 0,
      // opt41: daily rollups already store cached/completion separately.
      cached: dayData ? (dayData.cachedTokens || 0) : 0,
      completion: dayData ? (dayData.completionTokens || 0) : 0,
    };
  });
}

function formatLogDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// No-op: request log is now derived from usageHistory table on read.
export async function appendRequestLog() {}

export async function getRecentLogs(limit = 200) {
  try {
    limit = Math.min(1000, Math.max(1, Math.floor(Number(limit)) || 200));
    const db = await getAdapter();
    const rows = db.all(
      `SELECT timestamp, provider, model, connectionId, promptTokens, completionTokens, status, tokens, meta, apiKey FROM usageHistory ORDER BY id DESC LIMIT ?`,
      [limit],
    );
    if (!rows.length) return [];

    // M1: names come from the slim 30s-cached helper, not a full
    // decrypt-all — the log needs only id→name, same as the stats path.
    const connMap = await getConnectionMapCached();

    return rows.map((r) => {
      const ts = formatLogDate(new Date(r.timestamp));
      const p = r.provider || "-";
      const m = r.model || "-";
      const account = connMap[r.connectionId] || r.connectionId || "-";
      const tk = r.tokens ? parseJson(r.tokens, {}) : {};
      const sent = r.promptTokens ?? tk.prompt_tokens ?? "-";
      const received = r.completionTokens ?? tk.completion_tokens ?? "-";
      // Spam/abuse attribution: flag + client IP + masked key, from the
      // usage row's meta (rows recorded before this feature show "—").
      const meta = r.meta ? parseJson(r.meta, {}) : {};
      const ip = meta.clientIp || "unknown";
      const flag = countryFlag(meta.country || "unknown");
      const key = meta.apiKeyMasked || maskApiKey(r.apiKey) || "-";
      const attribution = ip === "unknown" ? "— | —" : `${flag ? `${flag} ` : ""}${ip} | ${key}`;
      return `${ts} | ${m} | ${p} | ${account} | ${sent} | ${received} | ${r.status || "-"} | ${attribution}`;
    });
  } catch (e) {
    console.error("[usageRepo] getRecentLogs failed:", e.message);
    return [];
  }
}
