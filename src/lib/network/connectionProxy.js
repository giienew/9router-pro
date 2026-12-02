import { getProxyPoolById, getProxyPools } from "@/models";

// Safely normalize any value into a trimmed string.
function normalizeString(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

// ─── Proxy pool rotation state (in-memory) ─────────────────────────
const rotateState = new Map(); // providerId → { index }
// Single-process assumption: rotation indexes are per process; under
// multi-process, pools rotate independently per process.

/**
 * Pick one proxy pool ID from a list based on strategy.
 * round-robin: cycle sequentially (in-memory, resets on restart)
 * random:      uniform random pick
 * none/single: return first entry
 */
export function pickProxyPoolId(poolIds, strategy, providerId) {
  if (!poolIds || poolIds.length === 0) return null;
  if (poolIds.length === 1) return poolIds[0];

  if (strategy === "round-robin") {
    const state = rotateState.get(providerId) || { index: -1 };
    state.index = (state.index + 1) % poolIds.length;
    rotateState.set(providerId, state);
    return poolIds[state.index];
  }

  if (strategy === "random") {
    return poolIds[Math.floor(Math.random() * poolIds.length)];
  }

  return poolIds[0]; // "none" or unknown
}

/**
 * Resolve which pool IDs a rotation runs over. A saved selection
 * (providerStrategies proxyPoolIds) restricts rotation to those pools;
 * an empty or absent selection keeps the legacy behavior of rotating
 * across every usable active pool.
 */
export function resolveRotationPoolIds(allPools, selectedIds) {
  const usable = (allPools || []).filter((p) => p && p.id && p.proxyUrl).map((p) => p.id);
  if (!Array.isArray(selectedIds) || selectedIds.length === 0) return usable;
  const wanted = new Set(selectedIds);
  return usable.filter((id) => wanted.has(id));
}

/**
 * Normalize legacy proxy configuration.
 */
function normalizeLegacyProxy(providerSpecificData = {}) {
  const connectionProxyEnabled =
    providerSpecificData?.connectionProxyEnabled === true;

  const connectionProxyUrl = normalizeString(
    providerSpecificData?.connectionProxyUrl
  );

  const connectionNoProxy = normalizeString(
    providerSpecificData?.connectionNoProxy
  );

  return {
    connectionProxyEnabled,
    connectionProxyUrl,
    connectionNoProxy,
  };
}

/**
 * Resolve final proxy configuration.
 *
 * Priority:
 * 1. Proxy Pool
 * 2. Legacy Proxy
 * 3. No Proxy
 */
export async function resolveConnectionProxyConfig(
  providerSpecificData = {}
) {
  // Parsed before the try: the error path below needs to know whether a
  // pool was requested even when the pool lookup itself throws.
  const proxyPoolIdRaw = normalizeString(
    providerSpecificData?.proxyPoolId
  );

  // "__none__" means explicitly disabled
  const proxyPoolId =
    proxyPoolIdRaw === "__none__" ? "" : proxyPoolIdRaw;

  try {
    const legacy = normalizeLegacyProxy(providerSpecificData);

    // A strict pool must keep its guarantee even when the pool itself is not
    // usable (inactive, or saved without a url). Otherwise the unusable-pool
    // path below reports strictProxy:false and the request silently leaves
    // over the direct IP — the leak strict mode exists to prevent (#4333).
    let poolStrictProxy = false;

    /**
     * -----------------------------
     * Proxy Pool Resolution
     * -----------------------------
     */
    if (proxyPoolId) {
      const proxyPool = await getProxyPoolById(proxyPoolId);

      const proxyUrl = normalizeString(proxyPool?.proxyUrl);
      const noProxy = normalizeString(proxyPool?.noProxy);

      const isValidPool =
        proxyPool &&
        proxyPool.isActive === true &&
        proxyUrl;

      poolStrictProxy = proxyPool?.strictProxy === true;

      if (isValidPool) {
        /**
         * Vercel/Cloudflare/Deno/Netlify relay proxies use base URL rewriting
         * instead of HTTP_PROXY environment variables.
         */
        if (proxyPool.type === "vercel" || proxyPool.type === "cloudflare" || proxyPool.type === "deno" || proxyPool.type === "netlify") {
          return {
            source: proxyPool.type,

            proxyPoolId,
            proxyPool,

            connectionProxyEnabled: false,
            connectionProxyUrl: "",
            connectionNoProxy: noProxy,

            strictProxy: proxyPool.strictProxy === true,

            vercelRelayUrl: proxyUrl, // Still mapped to vercelRelayUrl in the unified payload since they use the exact same header spec
          };
        }

        /**
         * Standard proxy pool
         */
        return {
          source: "pool",

          proxyPoolId,
          proxyPool,

          connectionProxyEnabled: true,
          connectionProxyUrl: proxyUrl,
          connectionNoProxy: noProxy,

          strictProxy: proxyPool.strictProxy === true,
        };
      }
    }

    /**
     * -----------------------------
     * Legacy Proxy Fallback
     * -----------------------------
     */
    if (
      legacy.connectionProxyEnabled &&
      legacy.connectionProxyUrl
    ) {
      return {
        source: "legacy",

        proxyPoolId: proxyPoolId || null,
        proxyPool: null,

        strictProxy: poolStrictProxy,

        ...legacy,
      };
    }

    /**
     * -----------------------------
     * No Proxy Config
     * -----------------------------
     */
    return {
      source: "none",

      proxyPoolId: proxyPoolId || null,
      proxyPool: null,

      strictProxy: poolStrictProxy,

      ...legacy,
    };
  } catch (error) {
    console.error(
      "[resolveConnectionProxyConfig] Failed to resolve proxy config:",
      error
    );

    // Fail closed: a requested pool that cannot be resolved must never
    // silently fall back to the direct IP. proxyFetch throws when
    // strictProxy is true and no proxy resolved, so the request fails
    // loudly instead of leaking. No pool requested → direct was the
    // intent, nothing to protect.
    return {
      source: "error",

      proxyPoolId: proxyPoolId || null,
      proxyPool: null,

      connectionProxyEnabled: false,
      connectionProxyUrl: "",
      connectionNoProxy: "",

      strictProxy: proxyPoolId ? true : false,
    };
  }
}

/**
 * Resolve the provider-level proxy pool for one provider from its
 * providerStrategies override (settings). An explicitly picked pool wins;
 * otherwise a configured rotation (proxyPoolIds + rotateStrategy) picks
 * one pool per request. Returns the pool id, "__none__" when the provider
 * is explicitly direct, or null when nothing is configured. Shared by the
 * no-auth lane and the keyed lane — one source of truth, no drift.
 */
export async function resolveProviderLevelProxyPoolId(providerOverride, providerId) {
  if (!providerOverride) return null;
  const picked = providerOverride.proxyPoolId || null;
  if (picked) return picked;
  const strategy = providerOverride.rotateStrategy || "none";
  // A saved pool list with no rotation strategy is not inert: when the
  // list is non-empty, treat it as the provider pool list and use its
  // first usable entry (single-pool behaviour) instead of silently
  // falling back to direct. An empty/absent list still means "no
  // provider-level pool" — it must NOT borrow the first active pool.
  if (strategy === "none" && (!Array.isArray(providerOverride.proxyPoolIds) || providerOverride.proxyPoolIds.length === 0)) return null;
  const allPools = await getProxyPools({ isActive: true });
  const poolIds = resolveRotationPoolIds(allPools, providerOverride.proxyPoolIds);
  if (strategy === "none") return poolIds[0] || null;
  return pickProxyPoolId(poolIds, strategy, providerId);
}

/**
 * Effective pool for one keyed connection. Precedence:
 * 1. An explicit per-connection "__none__" (DIRECT on purpose) is never
 *    overridden — a deliberately direct key stays direct.
 * 2. The provider-level pool (single pick or rotation) wins over a
 *    per-connection pool, so changing it applies to every key at once.
 * 3. The per-connection pool is the fallback when nothing is set above.
 * Returns a pool id, "__none__", or null.
 */
export async function resolveEffectiveProxyPoolId(providerOverride, providerId, connectionPoolId) {
  if (connectionPoolId === "__none__") return "__none__";
  const providerPoolId = await resolveProviderLevelProxyPoolId(providerOverride, providerId);
  return providerPoolId || connectionPoolId || null;
}

/**
 * Resolve the full proxy config for a non-inference call site (connection
 * test, live-model listing, quota refresh, usage fetch, auto-ping) with the
 * SAME precedence inference uses in getProviderCredentials: provider-level
 * pool wins, per-connection pool is the fallback, an explicit "__none__"
 * stays DIRECT. `providerOverride` is the settings.providerStrategies
 * entry for this provider ({} when settings could not be loaded).
 */
export async function resolveEffectiveConnectionProxyConfig(providerId, providerSpecificData = {}, providerOverride = null) {
  const effectivePoolId = await resolveEffectiveProxyPoolId(
    providerOverride || {},
    providerId,
    providerSpecificData?.proxyPoolId
  );
  return resolveConnectionProxyConfig({
    ...(providerSpecificData || {}),
    proxyPoolId: effectivePoolId,
  });
}

/**
 * Auto proxy for connection TESTS (9Router Pro): when a connection has
 * no proxy of its own, a test may borrow one from the active standard
 * pools (round-robin) so the test reflects proxied reality instead of
 * the server's direct IP. Best-effort only — callers fall back to a
 * direct test when the borrowed proxy fails its pre-check. Relay pools
 * (vercel/cloudflare/deno/netlify) are never borrowed. Returns a config
 * in the same shape as resolveConnectionProxyConfig, or null.
 */
export async function resolveAutoTestProxy() {
  try {
    const pools = await getProxyPools({ isActive: true });
    const RELAY_TYPES = ["vercel", "cloudflare", "deno", "netlify"];
    const standard = (pools || []).filter(
      (p) => p && normalizeString(p.proxyUrl) && !RELAY_TYPES.includes(p.type)
    );
    if (!standard.length) return null;
    const pickedId = pickProxyPoolId(standard.map((p) => p.id), "round-robin", "__autotest__");
    const pool = standard.find((p) => p.id === pickedId) || standard[0];
    return {
      source: "auto-pool",
      proxyPoolId: pool.id,
      proxyPool: pool,
      connectionProxyEnabled: true,
      connectionProxyUrl: normalizeString(pool.proxyUrl),
      connectionNoProxy: normalizeString(pool.noProxy),
      strictProxy: false,
      autoProxy: true,
    };
  } catch {
    return null;
  }
}
