import { PROVIDER_MODELS, PROVIDER_ID_TO_ALIAS, getModelKind } from "@/shared/constants/models";
import {
  ALIAS_TO_ID,
  AI_PROVIDERS,
  FREE_PROVIDERS,
  getProviderAlias,
  isAnthropicCompatibleProvider,
  isOpenAICompatibleProvider,
} from "@/shared/constants/providers";
import { getProviderConnections, getCombos, getCustomModels, getModelAliases, getInjectVariants, getSettings, resolveComboContextWindow } from "@/lib/localDb";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { getKeyAccessContext, filterModelsListForKey } from "@/sse/services/keyAccess.js";
import { enforceBlockedIp } from "@/lib/spamAbuse.js";
import { AUTO_INTENTS } from "@/sse/services/autoRouting.js";
import { getModelsListCache, setModelsListCache } from "@/sse/services/modelsListCache.js";
import { resolveKiroModels } from "open-sse/services/kiroModels.js";
import { resolveKimchiModels } from "open-sse/services/kimchiModels.js";
import { resolveQoderModels, routableQoderModels } from "open-sse/services/qoderModels.js";
import { resolveCopilotModels } from "open-sse/services/copilotModels.js";
import { resolveClinepassModels, resolveClineModels } from "open-sse/services/clinepassModels.js";
import { resolveGrokCliModels } from "open-sse/services/grokCliModels.js";
import { resolveCursorModels } from "open-sse/services/cursorModels.js";
import { resolveZedModels } from "open-sse/shared/zedAuth.js";
import { resolveCommandCodeModels } from "open-sse/services/commandcodeModels.js";
import { resolveMiniMaxModels } from "open-sse/services/minimaxModels.js";
import { updateProviderCredentials } from "@/sse/services/tokenRefresh";
import { resolveConnectionProxyConfig, resolveEffectiveProxyPoolId } from "@/lib/network/connectionProxy";
import { capabilitiesFromServiceKind, getCapabilitiesForModel, aggregateComboCapabilities } from "open-sse/providers/capabilities.js";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { fetchLiveModelFeed, findLiveLimits } from "@/lib/liveModelFeed";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { getAzureDeploymentPool } from "open-sse/providers/azureDeployment.js";

// Qoder shares one live resolver across intl (qoder) and CN (qoder-cn); the
// credentials carry the provider id so qoderModels picks the right region's
// catalog endpoint.
async function resolveQoderLiveModels(conn, provider) {
  const result = await resolveQoderModels({
    provider,
    accessToken: conn.accessToken,
    // PAT (pt-...) connections keep the token in apiKey; without it the live
    // catalog silently fails and /v1/models falls back to the static list.
    apiKey: conn.apiKey,
    refreshToken: conn.refreshToken,
    email: conn.email,
    displayName: conn.displayName,
    providerSpecificData: conn.providerSpecificData || {}
  });
  // Visible + hidden (enable:false) catalog keys — chat routes all of them.
  const models = routableQoderModels(result);
  if (!models.length) return null;
  return { models: models.map((m) => ({ id: m.id, name: m.name })) };
}

// Combo seats use UI aliases; the model registry also has transport aliases.
// Capability overrides and catalog limits are keyed by provider id.
const ALIAS_TO_PROVIDER_ID = {
  ...Object.fromEntries(
    Object.entries(PROVIDER_ID_TO_ALIAS).map(([id, alias]) => [alias, id])
  ),
  ...ALIAS_TO_ID,
};

function comboSeatCapabilities(seat) {
  const slash = seat.indexOf("/");
  if (slash <= 0) return null;
  const alias = seat.slice(0, slash);
  // Strip a trailing thinking-level override like "(max)" or "(high)" before the
  // capability lookup — it is not part of the model id. Otherwise the lookup
  // misses the provider-scoped catalog entry and falls through to a default.
  const model = seat.slice(slash + 1).replace(/\([^()]+\)\s*$/, "").trim();
  return getCapabilitiesForModel(ALIAS_TO_PROVIDER_ID[alias] || alias, model);
}

// A combo/variant seat is servable with zero stored connections when its
// provider is a no-auth free provider (the router injects a virtual
// connection for it — see auth.js). Nested combo names (no slash) cannot
// be proven servable here, so they stay unlisted until a connection exists.
function isNoAuthSeat(seat) {
  if (typeof seat !== "string") return false;
  const slash = seat.indexOf("/");
  if (slash <= 0) return false;
  const alias = seat.slice(0, slash);
  const providerId = ALIAS_TO_PROVIDER_ID[alias] || alias;
  return FREE_PROVIDERS[providerId]?.noAuth === true;
}

// Per-provider live model resolvers. Each receives a connection record and
// returns { models: [{ id, name? }, ...] } | null on failure.
// Adding a provider here makes /v1/models prefer the live catalog for it.
const LIVE_MODEL_RESOLVERS = {
  minimax: (conn) => resolveMiniMaxModels(conn),
  opencode: async (conn) => {
    try {
      const res = await fetch("https://opencode.ai/zen/v1/models", {
        headers: { "x-opencode-client": "desktop" },
        cache: "no-store",
      });
      if (!res.ok) return null;
      const data = await res.json();
      const raw = Array.isArray(data?.models) ? data.models : Array.isArray(data?.data) ? data.data : [];
      const KNOWN_FREE = new Set(["big-pickle"]);
      const DEAD = new Set(["deepseek-v4-flash-free"]);
      const models = raw
        .filter((m) => {
          const id = m?.id || m?.name;
          if (typeof id !== "string") return false;
          return id.endsWith("-free") || KNOWN_FREE.has(id);
        })
        .filter((m) => !DEAD.has(m?.id || m?.name))
        .map((m) => {
          const id = m.id || m.name;
          const caps = {};
          if (m.limit?.context) caps.contextWindow = m.limit.context;
          if (m.limit?.output) caps.maxOutput = m.limit.output;
          if (m.capabilities?.reasoning?.supported) caps.reasoning = true;
          if (m.capabilities?.tools?.supported) caps.tools = true;
          return { id, name: m.name || id, capabilities: Object.keys(caps).length ? caps : undefined };
        });
      return models.length ? { models } : null;
    } catch {
      return null;
    }
  },
  kiro: async (conn) => {
    const result = await resolveKiroModels({
      accessToken: conn.accessToken,
      refreshToken: conn.refreshToken,
      providerSpecificData: conn.providerSpecificData || {}
    }, { log: console });
    return result?.models?.length ? { models: result.models } : null;
  },
  qoder: async (conn) => resolveQoderLiveModels(conn, "qoder"),
  "qoder-cn": async (conn) => resolveQoderLiveModels(conn, "qoder-cn"),
  kimchi: async (conn) => {
    const result = await resolveKimchiModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
      providerSpecificData: conn.providerSpecificData || {}
    }, { log: console });
    return result?.models?.length ? { models: result.models } : null;
  },
  github: async (conn) => {
    const result = await resolveCopilotModels({
      accessToken: conn.accessToken,
      refreshToken: conn.refreshToken,
      providerSpecificData: conn.providerSpecificData || {}
    }, {
      log: console,
      onCredentialsRefreshed: async (refreshed) => {
        await updateProviderCredentials(conn.id, {
          copilotToken: refreshed.copilotToken,
          copilotTokenExpiresAt: refreshed.copilotTokenExpiresAt,
          existingProviderSpecificData: conn.providerSpecificData || {},
        });
      },
    });
    return result?.models?.length ? { models: result.models } : null;
  },
  clinepass: async (conn) => {
    const result = await resolveClinepassModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
    });
    return result?.models?.length ? { models: result.models } : null;
  },
  cline: async (conn) => {
    const result = await resolveClineModels({
      accessToken: conn.accessToken,
      apiKey: conn.apiKey,
    });
    return result?.models?.length ? { models: result.models } : null;
  },
  "grok-cli": async (conn) => {
    // A5: route through the effective proxy pool, not just the
    // per-connection pool — the provider-level pool from settings
    // (providerStrategies) wins over the per-connection pool, and an
    // explicit per-connection "__none__" (DIRECT) is never overridden.
    // Same precedence as credential selection in auth.js.
    const settings = await getSettings().catch(() => ({}));
    const providerOverride = (settings.providerStrategies || {})["grok-cli"] || {};
    const effectivePoolId = await resolveEffectiveProxyPoolId(
      providerOverride,
      "grok-cli",
      conn.providerSpecificData?.proxyPoolId,
    );
    const proxy = await resolveConnectionProxyConfig({
      ...(conn.providerSpecificData || {}),
      proxyPoolId: effectivePoolId,
    });
    const result = await resolveGrokCliModels({
      ...conn,
      connectionId: conn.id,
    }, {
      log: console,
      proxyOptions: {
        connectionProxyEnabled: proxy.connectionProxyEnabled === true,
        connectionProxyUrl: proxy.connectionProxyUrl || "",
        connectionNoProxy: proxy.connectionNoProxy || "",
        vercelRelayUrl: proxy.vercelRelayUrl || "",
        strictProxy: proxy.strictProxy === true,
      },
      onCredentialsRefreshed: async (refreshed) => {
        await updateProviderCredentials(conn.id, {
          ...refreshed,
          existingProviderSpecificData: conn.providerSpecificData || {},
        });
      },
    });
    return result?.models?.length ? { models: result.models } : null;
  },
  cursor: async (conn) => {
    const result = await resolveCursorModels({
      accessToken: conn.accessToken,
      providerSpecificData: conn.providerSpecificData || {},
    }, { log: console });
    return result?.models?.length ? { models: result.models } : null;
  },
  zed: async (conn) => {
    const result = await resolveZedModels({
      accessToken: conn.accessToken,
      providerSpecificData: conn.providerSpecificData || {},
    });
    if (!result?.models?.length) return null;
    return {
      models: result.models
        .filter((m) => !m.isDisabled)
        .map((m) => ({
          id: m.id,
          name: m.name,
          capabilities: m.supportsTools ? { tools: true } : undefined,
        })),
    };
  },
  // CommandCode's catalog is public and account-independent, so no per-connection
  // credentials are needed — the connection only has to exist and be active.
  commandcode: async () => {
    const result = await resolveCommandCodeModels();
    if (!result?.models?.length) return null;
    return { models: result.models.map(({ id, name }) => ({ id, name })) };
  },
};

// Header sent by fetchCompatibleModelFeed to detect cross-instance /models fetches
// and break recursive loops between 9router instances connected to each other.
const INTERNAL_MODELS_FETCH_HEADER = "x-9r-internal-models-fetch";

// LLM kind sentinel — combos/models with no explicit kind default to LLM
const LLM_KIND = "llm";

// Map per-model `type` field (in PROVIDER_MODELS) to service kind.
// Models without `type` are treated as LLM.
const MODEL_TYPE_TO_KIND = {
  image: "image",
  tts: "tts",
  embedding: "embedding",
  stt: "stt",
  imageToText: "imageToText",
  video: "video",
  systemone: "systemone",
};

function modelKind(model) {
  const k = model?.kind || model?.type;
  if (!k) return LLM_KIND;
  return MODEL_TYPE_TO_KIND[k] || LLM_KIND;
}

// Build an id -> kind map where a model id listed under several kinds keeps
// the LLM entry. The static registry lists a few flagship ids twice — once
// as an LLM and once as an stt/transcription variant of the same model
// (gemini-2.5-pro/flash/flash-lite). A naive last-wins Map recorded them as
// stt and dropped them from the /v1/models LLM list entirely.
function buildKindById(models) {
  const map = new Map();
  for (const m of models || []) {
    if (!m?.id) continue;
    const k = modelKind(m);
    const prev = map.get(m.id);
    if (prev === undefined) map.set(m.id, k);
    else if (prev !== LLM_KIND && k === LLM_KIND) map.set(m.id, LLM_KIND);
  }
  return map;
}

// For dynamic/unknown model IDs (compatible providers, alias map, custom models)
// fall back to provider-level kind matching when per-model type is unavailable.
function inferKindFromUnknownModelId(modelId) {
  const lower = String(modelId).toLowerCase();
  if (/embed|bge-|voyage|e5-|nomic-embed/.test(lower)) return "embedding";
  if (/whisper|parakeet/.test(lower)) return "stt";
  if (/tts|speech|audio|voice/.test(lower)) return "tts";
  if (/image|imagen|dall-?e|flux|sdxl|sd-|stable-diffusion/.test(lower)) return "image";
  return LLM_KIND;
}

async function fetchCompatibleModelFeed(connection) {
  const baseUrl = typeof connection?.providerSpecificData?.baseUrl === "string"
    ? connection.providerSpecificData.baseUrl.trim().replace(/\/$/, "")
    : "";
  // Registry providers may declare a public modelsFetcher feed (dahl etc.)
  // even without a compatible-node baseUrl or an API key.
  const entry = AI_PROVIDERS[connection?.provider];
  const transport = entry?.transport || {};
  const derivedUrl = transport.validateUrl
    || (typeof transport.baseUrl === "string" && transport.baseUrl.includes("/chat/completions")
      ? transport.baseUrl.replace(/\/chat\/completions.*$/, "/models")
      : typeof transport.baseUrl === "string" && transport.baseUrl.endsWith("/messages")
        ? `${transport.baseUrl.slice(0, -9)}/models`
        : "");
  const fetcherUrl = entry?.modelsFetcher?.url || derivedUrl;
  if (!baseUrl && !fetcherUrl) return null;
  if (baseUrl && !connection?.apiKey) return null;

  let url = baseUrl ? `${baseUrl}/models` : fetcherUrl;
  const headers = {
    "Content-Type": "application/json",
  };

  if (!baseUrl) {
    if (connection?.apiKey) headers.Authorization = `Bearer ${connection.apiKey}`;
  } else if (isOpenAICompatibleProvider(connection.provider)) {
    headers.Authorization = `Bearer ${connection.apiKey}`;
  } else if (isAnthropicCompatibleProvider(connection.provider)) {
    if (url.endsWith("/messages/models")) {
      url = url.slice(0, -9);
    } else if (url.endsWith("/messages")) {
      url = `${url.slice(0, -9)}/models`;
    }
    headers["x-api-key"] = connection.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    headers.Authorization = `Bearer ${connection.apiKey}`;
  } else {
    return null;
  }

  // The feed carries ids AND limits; the fetcher caches ~5 min per
  // credential and returns null on any failure, so the caller falls back
  // to the static registry without ever emptying the provider.
  // Route through the effective proxy pool (provider-level rotation wins,
  // per-connection pool is the fallback): region-blocked gateways such as
  // tokenharbor reject the server's direct IP, so a direct feed fetch
  // silently returned null and their newest models never auto-detected.
  const settings = await getSettings().catch(() => ({}));
  const providerOverride = (settings.providerStrategies || {})[connection.provider] || {};
  const effectivePoolId = await resolveEffectiveProxyPoolId(
    providerOverride,
    connection.provider,
    connection.providerSpecificData?.proxyPoolId,
  ).catch(() => null);
  const proxy = await resolveConnectionProxyConfig({
    ...(connection.providerSpecificData || {}),
    proxyPoolId: effectivePoolId,
  }).catch(() => null);
  const proxyOptions = proxy ? {
    connectionProxyEnabled: proxy.connectionProxyEnabled === true,
    connectionProxyUrl: proxy.connectionProxyUrl || "",
    connectionNoProxy: proxy.connectionNoProxy || "",
    vercelRelayUrl: proxy.vercelRelayUrl || "",
    strictProxy: proxy.strictProxy === true,
  } : null;
  const hasProxy = proxyOptions && (proxyOptions.connectionProxyEnabled || proxyOptions.vercelRelayUrl);
  return fetchLiveModelFeed({
    url,
    headers: { ...headers, [INTERNAL_MODELS_FETCH_HEADER]: "1" },
    ...(hasProxy ? { fetchImpl: (u, opts) => proxyAwareFetch(u, opts, proxyOptions) } : {}),
  });
}

// Provider matches kindFilter when its serviceKinds intersect the requested kinds.
// LLM is the default kind for providers missing serviceKinds.
function providerMatchesKinds(providerId, kindFilter) {
  const provider = AI_PROVIDERS[providerId];
  const kinds = Array.isArray(provider?.serviceKinds) && provider.serviceKinds.length > 0
    ? provider.serviceKinds
    : [LLM_KIND];
  return kindFilter.some((k) => kinds.includes(k));
}

// Combo matches kindFilter when its `kind` field is in the list.
// Combos with no kind are treated as LLM.
function comboMatchesKinds(combo, kindFilter) {
  const kind = combo?.kind || LLM_KIND;
  return kindFilter.includes(kind);
}

// Nested combo names are valid seats — the model selector exposes them and
// chat routing resolves them recursively — but a no-slash seat is otherwise
// treated as a literal model and publishes the 200k floor. Expand nested
// names (cycle-guarded) so the published window is the true min across the
// whole chain.
function comboSeatLimits(combo, combosByName, { visiting = new Set(), resolveSeatCaps = comboSeatCapabilities } = {}) {
  const name = typeof combo?.name === "string" ? combo.name : null;
  if (name) {
    if (visiting.has(name)) return { contextWindow: undefined, maxOutput: undefined };
    visiting.add(name);
  }

  let contextWindow = Infinity;
  let maxContextWindow = -Infinity;
  let maxOutput = Infinity;
  try {
    for (const seat of Array.isArray(combo?.models) ? combo.models : []) {
      if (typeof seat !== "string") continue;
      const slash = seat.indexOf("/");
      if (slash <= 0) {
        const nested = combosByName.get(seat);
        if (nested) {
          const nestedLimits = comboSeatLimits(nested, combosByName, { visiting, resolveSeatCaps });
          if (Number.isFinite(nestedLimits.contextWindow)) {
            contextWindow = Math.min(contextWindow, nestedLimits.contextWindow);
            maxContextWindow = Math.max(maxContextWindow, nestedLimits.contextWindow);
          }
          if (Number.isFinite(nestedLimits.maxOutput)) maxOutput = Math.min(maxOutput, nestedLimits.maxOutput);
          continue;
        }
      }
      const caps = resolveSeatCaps(seat) || getCapabilitiesForModel(null, seat);
      if (Number.isFinite(caps?.contextWindow)) {
        contextWindow = Math.min(contextWindow, caps.contextWindow);
        maxContextWindow = Math.max(maxContextWindow, caps.contextWindow);
      }
      if (Number.isFinite(caps?.maxOutput)) maxOutput = Math.min(maxOutput, caps.maxOutput);
    }
  } finally {
    if (name) visiting.delete(name);
  }

  // Context-window mode (rival-ref sweep 2026-11-19): "min" (default)
  // advertises the smallest member's window; "max" the largest;
  // "custom" the stored value. A nested combo already resolved its own
  // mode, so the parent's min/max aggregates the nested effective values.
  const effectiveWindow = resolveComboContextWindow(
    combo?.contextWindowMode, combo?.contextWindow, contextWindow, maxContextWindow
  );

  return {
    contextWindow: effectiveWindow,
    maxOutput: Number.isFinite(maxOutput) ? maxOutput : undefined,
  };
}

/**
 * Build OpenAI-format models list filtered by service kinds.
 * @param {string[]} kindFilter - List of service kinds to include (e.g. ["llm"], ["webSearch","webFetch"]).
 */
export async function buildModelsList(kindFilter, options = {}) {
  // When this header is present, the /v1/models request came from another
  // 9router instance's fetchCompatibleModelFeed — skip dynamic fetch to break
  // cross-instance recursive loops.
  const skipDynamicFetch = options.skipDynamicFetch === true;
  let connections = [];
  try {
    connections = await getProviderConnections();
    connections = connections.filter(c => c.isActive !== false);
  } catch (e) {
    // G2 honesty: a DB error must NOT silently fall through to the full
    // static catalog. The GET handlers turn this into a 500, so a client
    // during a DB outage sees an error — not hundreds of model ids that
    // would all fail at request time.
    console.log("Could not fetch providers for /v1/models:", e?.message || e);
    throw new Error("Failed to load provider connections for /v1/models");
  }

  let combos = [];
  try {
    combos = await getCombos();
  } catch (e) {
    console.log("Could not fetch combos");
  }

  let customModels = [];
  try {
    customModels = await getCustomModels();
  } catch (e) {
    console.log("Could not fetch custom models");
  }

  let modelAliases = {};
  try {
    modelAliases = await getModelAliases();
  } catch (e) {
    console.log("Could not fetch model aliases");
  }

  let disabledByAlias = {};
  try {
    disabledByAlias = await getDisabledModels();
  } catch (e) {
    console.log("Could not fetch disabled models");
  }
  const isDisabled = (alias, modelId) => Array.isArray(disabledByAlias[alias]) && disabledByAlias[alias].includes(modelId);

  const activeConnectionByProvider = new Map();
  for (const conn of connections) {
    if (!activeConnectionByProvider.has(conn.provider)) {
      activeConnectionByProvider.set(conn.provider, conn);
    }
  }

  // Include no-auth free providers (e.g. opencode) so their models are exposed in /v1/models
  for (const [id, provider] of Object.entries(FREE_PROVIDERS || {})) {
    if (provider?.noAuth && !activeConnectionByProvider.has(id)) {
      activeConnectionByProvider.set(id, {
        id: "noauth",
        provider: id,
        isActive: true,
      });
    }
  }

  const models = [];
  const combosByName = new Map(
    combos.filter((c) => typeof c?.name === "string").map((c) => [c.name, c]),
  );

  // Ids servable with zero stored connections (no-auth free lane only).
  // Collected as combos/variants are pushed; the zero-connections branch
  // below keeps exactly these and drops the rest.
  const noAuthServableIds = new Set();

  // Lookup map so aggregateComboCapabilities can recursively resolve nested combos
  const comboByName = Object.fromEntries(combos.map((c) => [c.name, c.models]));

  // Live /v1/models feeds for OpenAI/Anthropic-compatible nodes (Go PR #1261
  // pattern): the gateway's own context_length / max_completion_tokens beat
  // the static pattern tables. Fetched concurrently, cached ~5 min per
  // credential inside the fetcher; any failure leaves the provider out of
  // this map and the static registry decides, exactly as before. Skipped
  // entirely on cross-instance fetches (skipDynamicFetch) so two 9router
  // instances pointed at each other cannot recurse.
  const liveFeedByProvider = new Map();
  if (!skipDynamicFetch) {
    const feedEntries = [...activeConnectionByProvider.entries()].filter(([providerId, conn]) =>
      ((isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId))
        && typeof conn?.apiKey === "string" && conn.apiKey !== ""
        && typeof conn?.providerSpecificData?.baseUrl === "string"
        && conn.providerSpecificData.baseUrl.trim() !== "")
      || Boolean(AI_PROVIDERS[providerId]?.modelsFetcher?.url
        || AI_PROVIDERS[providerId]?.transport?.validateUrl
        || /\/(chat\/completions|messages)$/.test(AI_PROVIDERS[providerId]?.transport?.baseUrl || ""))
    );
    if (feedEntries.length) {
      const settled = await Promise.all(feedEntries.map(async ([providerId, conn]) => {
        try {
          return [providerId, await fetchCompatibleModelFeed(conn)];
        } catch (err) {
          console.log(`Live model feed failed for ${providerId}: ${err?.message || err}`);
          return [providerId, null];
        }
      }));
      for (const [providerId, feed] of settled) if (feed) liveFeedByProvider.set(providerId, feed);
    }
  }

  // Live limits for one combo seat ("alias/model"), resolved through the
  // same alias -> provider map the static path uses. A seat whose provider
  // has no live feed (or a custom prefix the alias map cannot resolve)
  // returns null and the static capabilities decide.
  const liveLimitsForSeat = (seat) => {
    if (typeof seat !== "string") return null;
    const slash = seat.indexOf("/");
    if (slash <= 0) return null;
    const providerId = ALIAS_TO_PROVIDER_ID[seat.slice(0, slash)] || seat.slice(0, slash);
    const feed = liveFeedByProvider.get(providerId);
    return feed ? findLiveLimits(feed.limits, seat.slice(slash + 1)) : null;
  };
  // Seat capabilities with live limits merged over the static ones, so a
  // combo's `capabilities` block and its snake_case limits agree — agent
  // clients reading either shape get the same window.
  const liveSeatCapabilities = (seat) => {
    const base = comboSeatCapabilities(seat);
    const live = liveLimitsForSeat(seat);
    if (!live) return base;
    return {
      ...(base || {}),
      ...(Number.isFinite(live.contextWindow) ? { contextWindow: live.contextWindow } : {}),
      ...(Number.isFinite(live.maxOutput) ? { maxOutput: live.maxOutput } : {}),
    };
  };

  // Combos first (filtered by kind). Web combos expose `kind` so AI knows search vs fetch.
  for (const combo of combos) {
    if (!comboMatchesKinds(combo, kindFilter)) continue;
    const entry = {
      id: combo.name,
      object: "model",
      owned_by: "combo",
    };
    if (combo.kind === "webSearch" || combo.kind === "webFetch") {
      entry.kind = combo.kind;
    } else {
      const comboCaps = aggregateComboCapabilities(combo.models, comboByName, liveSeatCapabilities);
      if (comboCaps) entry.capabilities = comboCaps;
      // Advertised window follows the combo's context-window mode
      // (min/max/custom, default min). Combo entries were the only models
      // on this endpoint that published no limits at all, which leaves a
      // client to guess from the name — and it guesses high (see the
      // snake_case note on the per-provider path).
      const { contextWindow, maxOutput } = comboSeatLimits(combo, combosByName, { resolveSeatCaps: liveSeatCapabilities });
      if (Number.isFinite(contextWindow)) entry.context_length = contextWindow;
      if (Number.isFinite(maxOutput)) entry.max_completion_tokens = maxOutput;
    }
    models.push(entry);
    // A combo whose every seat is a no-auth free model serves with zero
    // stored connections — keep it listed on a fresh install (it is the
    // zero-config working combo). Anything else is dropped below.
    if (Array.isArray(combo.models) && combo.models.length > 0 && combo.models.every(isNoAuthSeat)) {
      noAuthServableIds.add(combo.name);
    }
  }

  // Variants are directly routable models too (no backing combo): list
  // each variant name so pickers keep offering direct variant picks.
  // A name that still has a backing combo is skipped (the combo entry
  // above already lists it) so the transition never duplicates ids.
  // Listed regardless of `enabled` — `enabled` only gates prompt
  // injection, not routability (same as their backing combos were).
  // PATCH-ABCE (C): a variant may be backed by a combo name (no "/") —
  // list it too; capabilities come from the combo's first member when
  // the backing is a combo, else from the provider/model.
  if (kindFilter.includes(LLM_KIND)) {
    const variants = await getInjectVariants().catch(() => ({}));
    for (const [name, entry] of Object.entries(variants)) {
      if (combosByName.has(name)) continue;
      if (typeof entry?.model !== "string" || !entry.model) continue;
      let alias = "";
      let modelId = entry.model;
      if (entry.model.includes("/")) {
        const slash = entry.model.indexOf("/");
        alias = entry.model.slice(0, slash);
        modelId = entry.model.slice(slash + 1);
      } else {
        // Combo-backed variant: capabilities from the combo's first
        // member (best-effort; a missing combo just lists without caps).
        const comboRow = combosByName.get(entry.model);
        const firstMember = comboRow?.models?.[0];
        if (typeof firstMember === "string" && firstMember.includes("/")) {
          const slash = firstMember.indexOf("/");
          alias = firstMember.slice(0, slash);
          modelId = firstMember.slice(slash + 1);
        }
      }
      let capabilities;
      try {
        capabilities = getCapabilitiesForModel(alias, modelId) || undefined;
      } catch {
        capabilities = undefined;
      }
      models.push({
        id: name,
        object: "model",
        owned_by: "variant",
        ...(capabilities ? { capabilities } : {}),
      });
      if (isNoAuthSeat(entry.model)) noAuthServableIds.add(name);
    }
  }

  // G6 discoverability: `auto:<intent>` targets are routable model ids
  // (see autoRouting.js AUTO_INTENTS and the chat handler's auto branch),
  // but nothing in the model list ever named them, so no client or
  // picker could discover auto-routing from the API. List them with
  // owned_by "auto". This changes listing only — auto-routing scoring
  // and expansion are untouched. Like combos/variants above, they are
  // cleared by the zero-connections branch below, since auto-routing
  // needs at least one stored connection to produce a candidate.
  if (kindFilter.includes(LLM_KIND)) {
    for (const intent of AUTO_INTENTS) {
      models.push({ id: `auto:${intent}`, object: "model", owned_by: "auto" });
    }
  }

  if (connections.length === 0) {
    // G2 honesty: with no stored connections, the full static catalog
    // was a lie — every listed id failed at request time. Drop the
    // combos/variants pushed above too (their seats have no connection
    // to serve through) and fall through to the provider loop below,
    // which iterates only activeConnectionByProvider: with zero stored
    // connections that map holds exactly the no-auth providers, which
    // serve through a virtual connection (see auth.js) and are the
    // only models that can honestly be listed here. A fleet with no
    // no-auth providers therefore returns an empty list.
    // One exception: combos/variants whose every seat is a no-auth free
    // model (e.g. the seeded `free` combo) DO serve with zero stored
    // connections, so keeping them listed is honest — and they are the
    // new user's zero-config first request. auto:* intents are never
    // kept: auto-routing needs at least one stored connection to
    // produce a candidate.
    const kept = models.filter((m) => noAuthServableIds.has(m.id));
    models.length = 0;
    models.push(...kept);
  }

    // Live catalogs resolve concurrently under one shared budget: sequential
    // awaits summed every provider's latency into the /v1/models response.
    // Providers with explicit enabledModels keep their static list (as
    // before) and kind-filtered-out providers are never resolved.
    // On budget expiry, providers without a result fall back to their
    // static lists below; the in-flight fetches finish unobserved.
    const LIVE_RESOLVER_BUDGET_MS = 30000;
    const liveByProvider = new Map();
    const liveEntries = [...activeConnectionByProvider.entries()].filter(([providerId, conn]) => {
      if (!LIVE_MODEL_RESOLVERS[providerId]) return false;
      if (!providerMatchesKinds(providerId, kindFilter)) return false;
      const enabledModels = conn?.providerSpecificData?.enabledModels;
      return !(Array.isArray(enabledModels) && enabledModels.length > 0);
    });
    if (liveEntries.length) {
      const settled = await Promise.race([
        Promise.all(liveEntries.map(async ([providerId, conn]) => {
          try {
            const live = await LIVE_MODEL_RESOLVERS[providerId](conn);
            return [providerId, live?.models?.length ? live : null];
          } catch (err) {
            console.log(`Live model fetch failed for ${providerId}: ${err?.message || err}`);
            return [providerId, null];
          }
        })),
        new Promise((resolve) => setTimeout(() => resolve(null), LIVE_RESOLVER_BUDGET_MS)),
      ]);
      if (settled) for (const [providerId, live] of settled) liveByProvider.set(providerId, live);
    }

    for (const [providerId, conn] of activeConnectionByProvider.entries()) {
      if (!providerMatchesKinds(providerId, kindFilter)) continue;

      const staticAlias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
      const outputAlias = (
        conn?.providerSpecificData?.prefix
        || getProviderAlias(providerId)
        || staticAlias
      ).trim();
      const providerModels = PROVIDER_MODELS[staticAlias] || [];
      let enabledModels = conn?.providerSpecificData?.enabledModels;
      if (providerId === "azure") {
        const pooledModels = connections.filter((connection) => connection.provider === providerId)
          .flatMap((connection) => getAzureDeploymentPool(connection.providerSpecificData));
        enabledModels = [...(Array.isArray(enabledModels) ? enabledModels : []), ...pooledModels];
      }
      const hasExplicitEnabledModels =
        Array.isArray(enabledModels) && enabledModels.length > 0;
      const isCompatibleProvider =
        isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId);
      const catalogProvider = isCompatibleProvider ? outputAlias : providerId;

      // Build kind lookup for static models so we can filter even when only IDs are exposed
      const staticModelKindById = buildKindById(providerModels);
      let liveModelKindById = new Map();
      let liveCapabilitiesById = new Map();

      let rawModelIds = hasExplicitEnabledModels
        ? Array.from(
            new Set(
              enabledModels.filter(
                (modelId) => typeof modelId === "string" && modelId.trim() !== "",
              ),
            ),
          )
        : providerModels.map((model) => model.id);

      // Auto-detect: union the live feed ids into the static list so a
      // gateway's newest models appear without a registry update. An
      // explicit enabledModels list stays authoritative (user-curated).
      if (!hasExplicitEnabledModels && liveFeedByProvider.has(providerId)) {
        const feed = liveFeedByProvider.get(providerId);
        if (feed?.ids?.length) {
          rawModelIds = Array.from(new Set([...rawModelIds, ...feed.ids]));
        }
      }

      // Config-driven live catalog override (e.g. Kiro returns dynamic
      // -thinking/-agentic variants per account), resolved concurrently
      // above. On failure or budget expiry, fall back to whatever
      // rawModelIds already holds.
      const live = liveByProvider.get(providerId);
      if (live?.models?.length) {
        // Union, never replace: a live catalog that drops a seeded model
        // (e.g. opencode zen dropping muse-spark-1.3-contributor-free)
        // must not erase the static seed the free combo still seats.
        rawModelIds = hasExplicitEnabledModels
          ? live.models.map((m) => m.id)
          : Array.from(new Set([...rawModelIds, ...live.models.map((m) => m.id)]));
        liveModelKindById = buildKindById(live.models.filter((m) => m?.id));
        liveCapabilitiesById = new Map(
          live.models
            .filter((m) => m?.id && m.capabilities)
            .map((m) => [m.id, m.capabilities])
        );
      }

      const modelIds = rawModelIds
        .map((modelId) => {
          if (modelId.startsWith(`${outputAlias}/`)) {
            return modelId.slice(outputAlias.length + 1);
          }
          if (modelId.startsWith(`${staticAlias}/`)) {
            return modelId.slice(staticAlias.length + 1);
          }
          if (modelId.startsWith(`${providerId}/`)) {
            return modelId.slice(providerId.length + 1);
          }
          return modelId;
        })
        .filter((modelId) => typeof modelId === "string" && modelId.trim() !== "");

      const customModelKindById = new Map();
      const customModelIds = customModels
        .filter((m) => {
          if (!m?.id) return false;
          const kind = getModelKind(m) || LLM_KIND;
          // imageToText custom models are vision-capable chat models: expose them
          // both in the default LLM list and in /v1/models/image-to-text.
          if (!kindFilter.includes(kind) && !(kind === "imageToText" && kindFilter.includes(LLM_KIND))) return false;
          const alias = m.providerAlias;
          return alias === staticAlias || alias === outputAlias || alias === providerId;
        })
        .map((m) => {
          const modelId = String(m.id).trim();
          if (modelId) customModelKindById.set(modelId, getModelKind(m) || LLM_KIND);
          return modelId;
        })
        .filter((modelId) => modelId !== "");

      const aliasModelIds = Object.values(modelAliases || {})
        .filter((fullModel) => {
          if (typeof fullModel !== "string" || !fullModel.includes("/")) return false;
          return (
            fullModel.startsWith(`${outputAlias}/`) ||
            fullModel.startsWith(`${staticAlias}/`) ||
            fullModel.startsWith(`${providerId}/`)
          );
        })
        .map((fullModel) => {
          if (fullModel.startsWith(`${outputAlias}/`)) {
            return fullModel.slice(outputAlias.length + 1);
          }
          if (fullModel.startsWith(`${staticAlias}/`)) {
            return fullModel.slice(staticAlias.length + 1);
          }
          if (fullModel.startsWith(`${providerId}/`)) {
            return fullModel.slice(providerId.length + 1);
          }
          return fullModel;
        })
        .filter((modelId) => typeof modelId === "string" && modelId.trim() !== "");

      const mergedModelIds = Array.from(new Set([...modelIds, ...customModelIds, ...aliasModelIds]));

      for (const modelId of mergedModelIds) {
        // Resolve kind: prefer custom/live metadata, then static, then ID heuristics.
        const customKind = customModelKindById.get(modelId);
        const liveKind = liveModelKindById.get(modelId);
        const kind = customKind || liveKind || staticModelKindById.get(modelId) || inferKindFromUnknownModelId(modelId);
        // imageToText custom models stay in the LLM list (vision-capable chat models)
        const allowAsLlm = kind === "imageToText" && kindFilter.includes(LLM_KIND);
        if (!kindFilter.includes(kind) && !allowAsLlm) continue;
        if (isDisabled(outputAlias, modelId) || isDisabled(staticAlias, modelId) || isDisabled(providerId, modelId)) continue;

        const model = {
          id: `${outputAlias}/${modelId}`,
          object: "model",
          owned_by: outputAlias,
        };
        // Live-catalog resolvers (kiro/qoder/github/clinepass) mostly only return
        // { id, name } — no per-model capability data. Fall back to the same
        // pattern-matched capabilities the dashboard uses (useModelCaps.js) so
        // dynamically-discovered LLM models still surface vision/reasoning/search/tools.
        const liveCaps = liveCapabilitiesById.get(modelId);
        const serviceCaps = capabilitiesFromServiceKind(customKind || liveKind);
        const caps = liveCaps || serviceCaps || (kind === LLM_KIND ? getCapabilitiesForModel(providerId, modelId, catalogProvider) : null);
        if (caps) model.capabilities = caps;
        // Token limits under the snake_case names the OpenAI/OpenRouter
        // convention uses. `capabilities.contextWindow` is camelCase and nested,
        // so clients matching context_length find nothing, fall back to guessing
        // the window from the model name, and guess high — a 372k model read as
        // 1.05M never reaches its compaction threshold and hard-fails upstream.
        // Emitted at top level because not every client recurses into nested
        // objects; the camelCase `capabilities` block stays for compatibility.
        if (kind === LLM_KIND || allowAsLlm) {
          let contextWindow = caps?.contextWindow;
          let maxOutput = caps?.maxOutput;
          // Live-catalog and service-kind capabilities are usually partial
          // (often just { tools: true }), so fill the gaps from the static
          // table rather than emitting null and leaving clients to guess.
          if (!Number.isFinite(contextWindow) || !Number.isFinite(maxOutput)) {
            const fallback = getCapabilitiesForModel(providerId, modelId, catalogProvider);
            if (!Number.isFinite(contextWindow)) contextWindow = fallback.contextWindow;
            if (!Number.isFinite(maxOutput)) maxOutput = fallback.maxOutput;
          }
          // Live feed wins over the static table when the gateway
          // publishes the model: the gateway knows its own truncation
          // point, the pattern table only guesses from the name. A
          // missing feed or a model absent from it keeps today's values.
          const liveLimits = liveFeedByProvider.has(providerId)
            ? findLiveLimits(liveFeedByProvider.get(providerId).limits, modelId)
            : null;
          if (Number.isFinite(liveLimits?.contextWindow)) contextWindow = liveLimits.contextWindow;
          if (Number.isFinite(liveLimits?.maxOutput)) maxOutput = liveLimits.maxOutput;
          if (Number.isFinite(contextWindow)) model.context_length = contextWindow;
          if (Number.isFinite(maxOutput)) model.max_completion_tokens = maxOutput;
          // Keep the nested capabilities block consistent with the
          // published snake_case limits, so agent clients reading either
          // shape get the same window.
          if (caps && liveLimits && (Number.isFinite(liveLimits.contextWindow) || Number.isFinite(liveLimits.maxOutput))) {
            model.capabilities = {
              ...caps,
              ...(Number.isFinite(contextWindow) ? { contextWindow } : {}),
              ...(Number.isFinite(maxOutput) ? { maxOutput } : {}),
            };
          }
          // Thinking/effort levels the model accepts (upstream 0.5.119 +
          // XRouter publish the same field). Null for models without
          // reasoning, so non-reasoning models stay unchanged.
          const levels = getThinkingLevels(providerId, modelId);
          if (levels?.length) model.thinking_levels = levels;
        }
        models.push(model);
      }

      // Web search/fetch — provider IS the model, expose as {alias}/search and/or {alias}/fetch with explicit kind
      const providerInfo = AI_PROVIDERS[providerId];
      if (kindFilter.includes("webSearch") && providerInfo?.searchConfig) {
        models.push({
          id: `${outputAlias}/search`,
          object: "model",
          kind: "webSearch",
          owned_by: outputAlias,
        });
      }
      if (kindFilter.includes("webFetch") && providerInfo?.fetchConfig) {
        models.push({
          id: `${outputAlias}/fetch`,
          object: "model",
          kind: "webFetch",
          owned_by: outputAlias,
        });
      }
    }

  const dedupedModels = [];
  const seenModelIds = new Set();
  for (const model of models) {
    if (!model?.id || seenModelIds.has(model.id)) continue;
    seenModelIds.add(model.id);
    dedupedModels.push(model);
  }

  return dedupedModels;
}

/**
 * Handle CORS preflight
 */
export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    },
  });
}

/**
 * GET /v1/models - OpenAI compatible models list (LLM/chat models only by default).
 * For other capabilities use /v1/models/{kind} (image, tts, stt, embedding, image-to-text, web).
 */
export async function GET(request) {
  try {
    // Spam/abuse IP blocklist: 403 before any catalog or live-model work.
    // The dashboard login is a different route and is never gated by it.
    const blocked = await enforceBlockedIp(request);
    if (blocked) return blocked;
    // Detect cross-instance recursive /models fetch (another 9router fetching our /models)
    const skipDynamicFetch = request?.headers?.get(INTERNAL_MODELS_FETCH_HEADER) === "1";
    const ctx = await getKeyAccessContext(request);
    // Key-scoped cache: restricted keys by key id, unrestricted keys share
    // the single "full" entry (they all see the unfiltered list).
    const cacheKey = ctx?.keyId ? `key:${ctx.keyId}` : "full";
    const cached = getModelsListCache(cacheKey);
    if (cached) {
      return Response.json({ object: "list", data: cached }, {
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    }
    const data = await filterModelsListForKey(
      ctx,
      await buildModelsList([LLM_KIND], { skipDynamicFetch })
    );
    setModelsListCache(cacheKey, data);
    return Response.json({ object: "list", data }, {
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  } catch (error) {
    console.log("Error fetching models:", error);
    return Response.json(
      { error: { message: "Failed to fetch models", type: "server_error" } },
      { status: 500 }
    );
  }
}
