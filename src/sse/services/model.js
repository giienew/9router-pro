// Re-export from open-sse with localDb integration
import { getModelAliases, getComboByName, getProviderNodes, getProviderConnections } from "@/lib/localDb";
import { parseModel as parseModelCore, resolveModelAliasFromMap, getModelInfoCore } from "open-sse/services/model.js";
import REGISTRY from "open-sse/providers/registry/index.js";
import { FREE_PROVIDERS, resolveProviderId } from "@/shared/constants/providers.js";

// Local provider alias overrides (HMR-friendly, applied on top of open-sse map)
const LOCAL_PROVIDER_ALIASES = {
  xmtp: "xiaomi-tokenplan",
  "xiaomi-tokenplan": "xiaomi-tokenplan",
};

const RESERVED_PROVIDER_PREFIXES = new Set(Object.keys(LOCAL_PROVIDER_ALIASES));
for (const entry of REGISTRY) {
  RESERVED_PROVIDER_PREFIXES.add(entry.id);
  if (entry.alias) RESERVED_PROVIDER_PREFIXES.add(entry.alias);
  for (const alias of entry.aliases || []) RESERVED_PROVIDER_PREFIXES.add(alias);
}

// Provider-node types, in the same lookup order the per-type queries used
// before (openai-compatible, then anthropic-compatible, then embedding).
const NODE_TYPE_ORDER = ["openai-compatible", "anthropic-compatible", "custom-embedding"];

// Find a user-defined provider node by its prefix, across node types.
// One query over the (small) providerNodes table instead of one per type.
async function findNodeByPrefix(prefix) {
  const nodes = await getProviderNodes().catch(() => []);
  for (const type of NODE_TYPE_ORDER) {
    const matched = (nodes || []).find((node) => node?.prefix === prefix && node?.type === type);
    if (matched) return matched;
  }
  return null;
}

// Fail-open: a DB read failure must never block routing — credential
// selection below reports the real error instead.
async function hasActiveConnections(providerId) {
  try {
    const connections = await getProviderConnections({ provider: providerId, isActive: true });
    return Array.isArray(connections) && connections.length > 0;
  } catch {
    return true;
  }
}

function isNoAuthProvider(providerId) {
  return FREE_PROVIDERS[resolveProviderId(providerId)]?.noAuth === true;
}

/**
 * Resolve a parsed `prefix/model` pair to the provider that serves it.
 *
 * Non-reserved prefixes route to a matching node as before. A reserved
 * prefix (a built-in provider id/alias such as `cf`, `dahl`, `glm`,
 * `tokenharbor`) keeps built-in priority — EXCEPT when the built-in
 * provider has no active connections while a node with that prefix
 * does (A1): /v1/models advertises the node as `tokenharbor/<model>`,
 * so routing it to the credential-less built-in id 404d every request
 * even though the node's keys were live. The node must itself hold
 * active connections: a bare node with no keys never steals the prefix,
 * so the `cf` built-in-first case keeps routing to `cloudflare-ai`.
 */
async function resolveProviderModel(parsed) {
  const node = await findNodeByPrefix(parsed.providerAlias);
  if (!node) return { provider: parsed.provider, model: parsed.model };

  if (!RESERVED_PROVIDER_PREFIXES.has(parsed.providerAlias)) {
    return { provider: node.id, model: parsed.model };
  }

  const [builtinHasConnections, nodeHasConnections] = await Promise.all([
    hasActiveConnections(parsed.provider),
    hasActiveConnections(node.id),
  ]);
  if (!builtinHasConnections && nodeHasConnections) {
    return { provider: node.id, model: parsed.model };
  }
  return { provider: parsed.provider, model: parsed.model };
}

export function parseModel(modelStr) {
  const parsed = parseModelCore(modelStr);
  if (parsed?.providerAlias && LOCAL_PROVIDER_ALIASES[parsed.providerAlias]) {
    return { ...parsed, provider: LOCAL_PROVIDER_ALIASES[parsed.providerAlias] };
  }
  return parsed;
}

/**
 * Resolve model alias from localDb
 */
export async function resolveModelAlias(alias) {
  const aliases = await getModelAliases();
  return resolveModelAliasFromMap(alias, aliases);
}

/**
 * Get full model info (parse or resolve).
 *
 * The returned object is `{ provider, model }` plus, on the bare-alias
 * path only, `noCredentials: true` when the resolved provider holds no
 * active connections and is not a no-auth free provider (B5 prefix
 * guard) — chat.js refuses those at resolution time instead of
 * grinding through rate limits and credential selection to 404.
 * Other handlers ignore the extra field.
 */
export async function getModelInfo(modelStr) {
  const parsed = parseModel(modelStr);

  if (!parsed.isAlias) {
    return resolveProviderModel(parsed);
  }

  // Check if this is a combo name before resolving as alias
  // This prevents combo names from being incorrectly routed to providers
  const combo = await getComboByName(parsed.model);
  if (combo) {
    // Return null provider to signal this should be handled as combo
    // The caller (handleChat) will detect this and handle it as combo
    return { provider: null, model: parsed.model };
  }

  // Alias path: resolve the raw target first so the node-aware
  // resolution above sees the target's own provider prefix. Aliases
  // used to resolve via resolveModelAliasFromMap only, with no node
  // check — an alias pointing at `tokenharbor/<model>` 404d, unlike
  // combos/variants which are converted at save time.
  const aliases = await getModelAliases().catch(() => ({}));
  const rawTarget = aliases?.[parsed.model];
  let resolved;
  if (typeof rawTarget === "string" && rawTarget.includes("/")) {
    resolved = await resolveProviderModel(parseModel(rawTarget));
  } else if (rawTarget && typeof rawTarget === "object" && rawTarget.provider && rawTarget.model) {
    resolved = await resolveProviderModel(parseModel(`${rawTarget.provider}/${rawTarget.model}`));
  } else {
    // Built-in aliases (e.g. grok-build) and bare-name inference live
    // in the core resolver.
    resolved = await getModelInfoCore(modelStr, getModelAliases);
  }

  // Ori: a bare claude-* id with no anthropic connection falls back to
  // a Claude OAuth connection instead of 404ing. Fail-open like the
  // rest of this resolver — a DB error keeps the original resolution.
  resolved = await fallbackToClaudeOAuth(resolved).catch(() => resolved);

  // B5 prefix guard: a bare model alias whose resolved provider has no
  // credentials is refused at resolution time. No-auth free providers
  // serve through a virtual connection, so they are never flagged.
  if (resolved?.provider && !isNoAuthProvider(resolved.provider)) {
    const hasConnections = await hasActiveConnections(resolveProviderId(resolved.provider));
    if (!hasConnections) return { ...resolved, noCredentials: true };
  }
  return resolved;
}

/**
 * Check if model is a combo and get models list
 * @returns {Promise<string[]|null>} Array of models or null if not a combo
 */
export async function getComboModels(modelStr) {
  // Only check if it's not in provider/model format
  if (modelStr.includes("/")) return null;

  const combo = await getComboByName(modelStr);
  if (combo && combo.models && combo.models.length > 0) {
    return combo.models;
  }
  return null;
}

// A bare `claude-*` id infers provider "anthropic" (API key). When no anthropic
// connection is active but a Claude OAuth connection is, use "claude" instead of
// failing with "No active credentials for provider: anthropic" (same idea as the
// Codex-only gpt-* rules in open-sse/services/model.js).
async function fallbackToClaudeOAuth(info) {
  if (info?.provider !== "anthropic") return info;
  const hasActive = async (provider) =>
    (await getProviderConnections({ provider, isActive: true })).length > 0;
  if (await hasActive("anthropic")) return info;
  if (!(await hasActive("claude"))) return info;
  return { ...info, provider: "claude" };
}
