import { NextResponse } from "next/server";
import {
  getProviderConnections,
  getProviderConnectionsPage,
  getProviderConnectionStats,
  bulkSetConnectionsActive,
  createProviderConnection,
  getApikeyConnectionNames,
  getProviderNodeById,
  getProviderNodes,
  getProxyPoolById,
} from "@/models";
import { allocateFreeName } from "@/lib/allocateName";
import { APIKEY_PROVIDERS } from "@/shared/constants/config";
import { AI_PROVIDERS, FREE_TIER_PROVIDERS, WEB_COOKIE_PROVIDERS, isOpenAICompatibleProvider, isAnthropicCompatibleProvider, isCustomEmbeddingProvider } from "@/shared/constants/providers";
import { normalizeProviderId, normalizeProviderSpecificData } from "@/lib/providerNormalization";
import { getProviderBreakerSnapshot } from "@/sse/services/providerBreaker.js";
import { toProviderConnectionResponse } from "@/lib/providerConnectionResponse";
import { getStatsCache, setStatsCache, invalidateStatsCache, STATS_TTL_MS } from "@/lib/providerStatsCache";

export const dynamic = "force-dynamic";

function normalizeProxyConfig(body = {}) {
  const enabled = body?.connectionProxyEnabled === true;
  const url = typeof body?.connectionProxyUrl === "string" ? body.connectionProxyUrl.trim() : "";
  const noProxy = typeof body?.connectionNoProxy === "string" ? body.connectionNoProxy.trim() : "";

  if (enabled && !url) {
    return { error: "Connection proxy URL is required when connection proxy is enabled" };
  }

  return {
    connectionProxyEnabled: enabled,
    connectionProxyUrl: url,
    connectionNoProxy: noProxy,
  };
}

async function normalizeProxyPoolId(proxyPoolId) {
  if (proxyPoolId === undefined || proxyPoolId === null || proxyPoolId === "") {
    return { proxyPoolId: null };
  }

  // "__none__" is a real marker, not "no pool": it means this key is
  // explicitly DIRECT and must never inherit a provider-level pool.
  // Persist it as-is so the guard in resolveEffectiveProxyPoolId can fire.
  if (proxyPoolId === "__none__") {
    return { proxyPoolId: "__none__" };
  }

  const normalizedId = String(proxyPoolId).trim();
  if (!normalizedId) {
    return { proxyPoolId: null };
  }

  const proxyPool = await getProxyPoolById(normalizedId);
  if (!proxyPool) {
    return { error: "Proxy pool not found" };
  }

  return { proxyPoolId: normalizedId };
}

// 9Router Pro: summary stats are computed from up to tens of thousands of
// rows — cache them briefly so reopening the providers page is instant.
// The cache lives in @/lib/providerStatsCache so every providers write path
// (PATCH, POST, [id] PUT/DELETE, test-batch) can invalidate it.

// 9Router Pro: lite projection for picker/list consumers that only need
// identity + status — drops error strings, model locks, and token material.
// Provider-scoped lite (?provider=<id>&lite=1, optionally &page=) also
// carries the ConnectionsCard row fields — displayName, lastError, the
// earliest unexpired model lock as `modelLockUntil`, and the legacy
// per-connection proxy scalars (already password-masked by
// toProviderConnectionResponse) — so the card no longer needs the full
// unpaginated dump to render. Global lite stays picker-slim: lastError
// strings across tens of thousands of rows are exactly what it avoids.
// Edit-modal-only psd (azure/cloudflare/aws/region) is NOT in lite;
// fetch GET /api/providers/<id> for the one row being edited.
function liteConnection(c, { card = false } = {}) {
  const psd = c.providerSpecificData && typeof c.providerSpecificData === "object" && !Array.isArray(c.providerSpecificData)
    ? c.providerSpecificData : {};
  const trimmedPsd = {};
  // Identity/picker fields only — but keep the small scalars a few
  // consumers legitimately read (custom model lists for CLI-tool
  // pickers, Xiaomi uid matching for duplicate detection).
  for (const k of ["nodeName", "prefix", "proxyPoolId", "enabledModels", "customModels", "defaultModel", "uid", "mimoUserId"]) {
    if (psd[k] !== undefined) trimmedPsd[k] = psd[k];
  }
  const lite = {
    id: c.id,
    provider: c.provider,
    authType: c.authType,
    name: c.name,
    email: c.email ?? null,
    isActive: c.isActive,
    priority: c.priority,
    testStatus: c.testStatus ?? null,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    ...(c.defaultModel !== undefined ? { defaultModel: c.defaultModel } : {}),
    providerSpecificData: trimmedPsd,
  };
  if (!card) return lite;
  for (const k of ["connectionProxyEnabled", "connectionProxyUrl", "connectionNoProxy"]) {
    if (psd[k] !== undefined) trimmedPsd[k] = psd[k];
  }
  const nowMs = Date.now();
  let modelLockUntil = null;
  for (const [k, v] of Object.entries(c)) {
    if (!k.startsWith("modelLock_") || !v) continue;
    const t = new Date(v).getTime();
    if (t > nowMs && (!modelLockUntil || t < new Date(modelLockUntil).getTime())) {
      modelLockUntil = typeof v === "string" ? v : new Date(t).toISOString();
    }
  }
  return {
    ...lite,
    displayName: c.displayName ?? null,
    lastError: c.lastError ?? null,
    modelLockUntil,
  };
}

// GET /api/providers - List connections.
// Pro additions: ?summary=1 → per-provider aggregates (tiny payload);
// ?provider=<id> → server-side filter; ?page=&pageSize=&search= →
// server-side pagination; ?lite=1 → slim projection for pickers
// (provider-scoped lite adds ConnectionsCard row fields, see above;
// combine ?provider=&page=&lite=1 for a paged card list).
export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    // Unpaginated full-dump guard: a bare GET returns every connection row
    // (SELECT * + map, tens of thousands). No in-app caller uses it — all
    // use ?summary=1, ?lite=1, or ?provider+page. ?provider= without page
    // stays allowed: ConnectionsCard renders a provider's full list.
    const hasForm = params.get("summary") === "1" || params.get("lite") === "1" || params.has("page") || params.has("provider");
    if (!hasForm) {
      return NextResponse.json({ error: "Use ?summary=1, ?lite=1, or ?provider=<id>&page=<n> to list connections." }, { status: 400 });
    }
    if (params.get("summary") === "1") {
      const cached = getStatsCache();
      if (!cached.data || Date.now() - cached.at > STATS_TTL_MS) {
        setStatsCache(await getProviderConnectionStats());
      }
      // Breaker states are live (they flip on failures) so they bypass the
      // stats cache — reading the in-memory map is cheap.
      // NOTE: provider health summary removed here — it loaded + decrypted
      // every connection and shipped 30k rows per call, uncached, with no
      // consumer reading it. Breaker entries gain `preTrip`: true when the breaker
      // is still closed but has failures in the window — the pre-trip
      // state, i.e. one failure away from opening. Original breaker
      // fields (state, failuresInWindow, openedAt, probeUntil) are kept
      // unchanged; see providerHealthSummary.js for the tier mapping.
      const rawBreakers = getProviderBreakerSnapshot();
      const breakers = {};
      for (const [provider, b] of Object.entries(rawBreakers)) {
        breakers[provider] = {
          ...b,
          preTrip: b.state === "closed" && (b.failuresInWindow || 0) > 0,
        };
      }
      return NextResponse.json({ stats: getStatsCache().data, breakers });
    }
    const providerFilter = params.get("provider") || undefined;
    const lite = params.get("lite") === "1";

    // Build nodeNameMap for compatible providers (id → name)
    let nodeNameMap = {};
    try {
      const nodes = await getProviderNodes();
      for (const node of nodes) {
        if (node.id && node.name) nodeNameMap[node.id] = node.name;
      }
    } catch { }

    // Hide sensitive fields, enrich name for compatible providers
    const shape = (list) => list.map(c => {
      const isCompatible = isOpenAICompatibleProvider(c.provider) || isAnthropicCompatibleProvider(c.provider);
      const name = isCompatible
        ? (c.name || nodeNameMap[c.provider] || c.providerSpecificData?.nodeName || c.provider)
        : c.name;
      const shaped = { ...toProviderConnectionResponse(c), name };
      return lite ? liteConnection(shaped, { card: !!providerFilter }) : shaped;
    });

    if (params.has("page")) {
      const paged = await getProviderConnectionsPage({
        provider: providerFilter,
        page: Number(params.get("page")) || 1,
        pageSize: Number(params.get("pageSize")) || 100,
        search: params.get("search") || "",
      });
      return NextResponse.json({
        connections: shape(paged.connections),
        total: paged.total,
        page: paged.page,
        pageSize: paged.pageSize,
      });
    }

    const connections = await getProviderConnections(
      providerFilter ? { provider: providerFilter } : {},
    );
    return NextResponse.json({ connections: shape(connections) });
  } catch (error) {
    console.log("Error fetching providers:", error);
    return NextResponse.json({ error: "Failed to fetch providers" }, { status: 500 });
  }
}

// PATCH /api/providers - 9Router Pro: bulk-toggle every connection of one
// provider (the list page's provider switch) in a single UPDATE.
export async function PATCH(request) {
  try {
    const { provider, authTypes, isActive } = await request.json();
    if (!provider || !Array.isArray(authTypes) || !authTypes.length) {
      return NextResponse.json({ error: "provider and authTypes are required" }, { status: 400 });
    }
    // A missing isActive must never silently disable a whole provider.
    if (typeof isActive !== "boolean") {
      return NextResponse.json({ error: "isActive (boolean) is required" }, { status: 400 });
    }
    const updated = await bulkSetConnectionsActive(provider, authTypes, !!isActive);
    invalidateStatsCache();
    return NextResponse.json({ updated });
  } catch (error) {
    console.log("Error bulk-toggling providers:", error);
    return NextResponse.json({ error: "Failed to update connections" }, { status: 500 });
  }
}

// POST /api/providers - Create new connection (API Key only, OAuth via separate flow)
export async function POST(request) {
  try {
    const body = await request.json();
    const provider = normalizeProviderId(body.provider);
    const { apiKey, name, displayName, priority, globalPriority, defaultModel, testStatus } = body;
    const proxyConfig = normalizeProxyConfig(body);
    if (proxyConfig.error) {
      return NextResponse.json({ error: proxyConfig.error }, { status: 400 });
    }

    const proxyPoolResult = await normalizeProxyPoolId(body.proxyPoolId);
    if (proxyPoolResult.error) {
      return NextResponse.json({ error: proxyPoolResult.error }, { status: 400 });
    }
    const proxyPoolId = proxyPoolResult.proxyPoolId;

    // Validation
    const isWebCookieProvider = !!WEB_COOKIE_PROVIDERS[provider];
    // Dual-auth providers (e.g. codebuddy-cn, xai) live under category "oauth" but also
    // accept an API key via authModes — they aren't in APIKEY_PROVIDERS, so allow them here.
    const supportsApiKeyMode = !!AI_PROVIDERS[provider]?.authModes?.includes("apikey");
    const isValidProvider = APIKEY_PROVIDERS[provider] ||
      FREE_TIER_PROVIDERS[provider] ||
      supportsApiKeyMode ||
      isWebCookieProvider ||
      isOpenAICompatibleProvider(provider) ||
      isAnthropicCompatibleProvider(provider) ||
      isCustomEmbeddingProvider(provider);

    if (!provider || !isValidProvider) {
      return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
    }
    // A provider may declare a providerSpecificData field that stands in for an API key — e.g.
    // Bedrock's `profile`, where the credential lives in the local AWS config and there is no
    // key to paste. Without this, following such a provider's own setup notice returns 400.
    const apiKeySubstitute = AI_PROVIDERS[provider]?.apiKeyOptionalWith;
    const hasApiKeySubstitute = !!(apiKeySubstitute && body.providerSpecificData?.[apiKeySubstitute]);
    if (!apiKey && provider !== "ollama-local" && !hasApiKeySubstitute) {
      return NextResponse.json({ error: `${isWebCookieProvider ? "Cookie value" : "API Key"} is required` }, { status: 400 });
    }
    const autoAllocate = body.autoAllocateName === true;
    const connectionName = name || displayName || AI_PROVIDERS[provider]?.name;
    if (!connectionName && !autoAllocate) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    let providerSpecificData = normalizeProviderSpecificData(provider, body, body.providerSpecificData);

    // Compatible LLM nodes support multiple API-key connections (key pool); runtime
    // rotates/fails over via getProviderCredentials. Embedding nodes stay single-connection.
    if (isOpenAICompatibleProvider(provider)) {
      const node = await getProviderNodeById(provider);
      if (!node) {
        return NextResponse.json({ error: "OpenAI Compatible node not found" }, { status: 404 });
      }
      providerSpecificData = {
        prefix: node.prefix,
        apiType: node.apiType,
        baseUrl: node.baseUrl,
        nodeName: node.name,
      };
    } else if (isAnthropicCompatibleProvider(provider)) {
      const node = await getProviderNodeById(provider);
      if (!node) {
        return NextResponse.json({ error: "Anthropic Compatible node not found" }, { status: 404 });
      }
      providerSpecificData = {
        prefix: node.prefix,
        baseUrl: node.baseUrl,
        nodeName: node.name,
      };
    } else if (isCustomEmbeddingProvider(provider)) {
      const node = await getProviderNodeById(provider);
      if (!node) {
        return NextResponse.json({ error: "Custom Embedding node not found" }, { status: 404 });
      }
      providerSpecificData = {
        prefix: node.prefix,
        baseUrl: node.baseUrl,
        nodeName: node.name,
      };
    }

    const mergedProviderSpecificData = {
      ...(providerSpecificData || {}),
      connectionProxyEnabled: proxyConfig.connectionProxyEnabled,
      connectionProxyUrl: proxyConfig.connectionProxyUrl,
      connectionNoProxy: proxyConfig.connectionNoProxy,
    };

    if (proxyPoolId !== null) {
      mergedProviderSpecificData.proxyPoolId = proxyPoolId;
    }

    // Bulk auto-allocation (opt21): the server, not the client's paginated
    // name list, is the source of truth for names. The bulk client sends
    // baseName + flag; the server scans DB names for the smallest free
    // "<base> <n>" (any N, any provider — a fully-taken front range simply
    // yields the next N) and retries past a race 409. Single adds (no flag)
    // keep the exact #4311 behavior: explicit name, 409 on collision, never
    // a silent overwrite, never an auto-rename.
    const createArgs = {
      provider,
      authType: isWebCookieProvider ? "cookie" : "apikey",
      apiKey: apiKey || "",
      priority: priority || 1,
      globalPriority: globalPriority || null,
      defaultModel: defaultModel || null,
      providerSpecificData: mergedProviderSpecificData,
      isActive: true,
      testStatus: testStatus || "unknown",
    };
    let newConnection;
    if (autoAllocate) {
      const allocateBase = (typeof body.baseName === "string" && body.baseName.trim()) ? body.baseName.trim() : "Key";
      const taken = new Set((await getApikeyConnectionNames(provider)).map((n) => n.toLowerCase()));
      for (let attempt = 0; attempt < 50; attempt++) {
        const candidate = allocateFreeName(allocateBase, taken);
        try {
          newConnection = await createProviderConnection({ ...createArgs, name: candidate, allowOverwrite: false });
          break;
        } catch (error) {
          if (error?.code !== "PROVIDER_NAME_CONFLICT") throw error;
          taken.add(candidate.toLowerCase());
        }
      }
      if (!newConnection) {
        return NextResponse.json({ error: "Could not allocate a free connection name after 50 attempts" }, { status: 500 });
      }
    } else {
      newConnection = await createProviderConnection({
        ...createArgs,
        name: connectionName,
        // POST with an id is an explicit edit of that connection; without one, a
        // name collision is refused rather than silently overwriting a key. #4311
        allowOverwrite: body.id ? true : (body.allowOverwrite === true || body.overwrite === true),
      });
    }

    invalidateStatsCache();
    return NextResponse.json(
      { connection: toProviderConnectionResponse(newConnection) },
      { status: 201 },
    );
  } catch (error) {
    if (error?.code === "PROVIDER_NAME_CONFLICT") {
      return NextResponse.json(
        { error: error.message, code: error.code, existingId: error.existingId, existingName: error.existingName },
        { status: 409 }
      );
    }
    console.log("Error creating provider:", error);
    return NextResponse.json({ error: "Failed to create provider" }, { status: 500 });
  }
}
