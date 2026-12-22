// 9Router Pro: duplicate base-URL guard for provider creation.
//
// Owner rule: when a user adds a provider with a base URL that already
// exists, refuse instead of creating a double provider — for every
// provider, built-in registry entries included, not just custom nodes.
// Comparison is normalized so trivially-different spellings of the same
// endpoint still collide: scheme, "www.", default ports, trailing
// slashes, query/fragment, and known endpoint suffixes
// (/chat/completions, /messages, /embeddings, ...) are ignored, because
// built-in transports store the full endpoint while custom nodes store
// the API root. Path segments that identify a different service or
// version (/v1 vs /v2, tenant paths, non-default ports) stay
// significant.
import REGISTRY from "open-sse/providers/registry/index.js";

const ENDPOINT_SUFFIXES = [
  "/chat/completions",
  "/audio/transcriptions",
  "/audio/translations",
  "/audio/speech",
  "/images/generations",
  "/images/edits",
  "/completions",
  "/responses",
  "/messages",
  "/embeddings",
  "/rerank",
  "/models",
];

export function normalizeBaseUrlForCompare(raw) {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  // Trailing dot is the same DNS name ("api.example.com." ≡
  // "api.example.com") and must not bypass the duplicate guard.
  let host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  if (host === "localhost" || host === "[::1]" || host === "::1") host = "127.0.0.1";

  // Default ports carry no identity; a non-default port is a different
  // service on the same host and stays significant.
  const port = url.port && !["80", "443"].includes(url.port) ? `:${url.port}` : "";

  let path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  let stripped = true;
  while (stripped) {
    stripped = false;
    const lower = path.toLowerCase();
    for (const suffix of ENDPOINT_SUFFIXES) {
      if (lower.endsWith(suffix)) {
        path = path.slice(0, -suffix.length).replace(/\/+$/, "");
        stripped = true;
        break;
      }
    }
  }

  return `${host}${port}${path}`;
}

function collectBaseUrls(value, out, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === "baseUrl" && typeof entry === "string") out.push(entry);
    else if (entry && typeof entry === "object") collectBaseUrls(entry, out, depth + 1);
  }
}

let builtinCache = null;
function builtinBaseUrls() {
  if (builtinCache) return builtinCache;
  const rows = [];
  for (const entry of REGISTRY) {
    const urls = [];
    collectBaseUrls(entry.transport, urls);
    collectBaseUrls(entry.transports, urls);
    collectBaseUrls(entry.media, urls);
    for (const key of ["embeddingConfig", "ttsConfig", "sttConfig", "imageConfig", "videoConfig", "searchConfig", "fetchConfig"]) {
      collectBaseUrls(entry[key], urls);
    }
    const name = entry.display?.name || entry.id;
    // Same endpoint can back several registry entries (mimo-free noAuth
    // and mmf apikey share one URL). A user adding that base URL wants
    // the card they can put a key on, so apikey entries win the match
    // regardless of registry order; oauth/free/noAuth stay matchable
    // when no apikey entry shares the endpoint.
    const rank = entry.category === "apikey" ? 0 : 1;
    for (const baseUrl of urls) {
      const normalized = normalizeBaseUrlForCompare(baseUrl);
      if (normalized) rows.push({ name, providerId: entry.id, baseUrl, normalized, rank });
    }
  }
  rows.sort((a, b) => a.rank - b.rank);
  builtinCache = rows;
  return rows;
}

/**
 * Find an existing provider (custom node or built-in) whose base URL is
 * the same endpoint as `candidate` after normalization.
 * Returns { name, providerId, baseUrl, source } or null.
 */
export function findDuplicateBaseUrl(candidate, { nodes = [], excludeNodeId = null } = {}) {
  const normalized = normalizeBaseUrlForCompare(candidate);
  if (!normalized) return null;

  for (const node of nodes) {
    if (!node || node.id === excludeNodeId) continue;
    if (normalizeBaseUrlForCompare(node.baseUrl) === normalized) {
      return { name: node.name || node.id, providerId: node.id, baseUrl: node.baseUrl, source: "custom" };
    }
  }

  for (const row of builtinBaseUrls()) {
    if (row.normalized === normalized) {
      return { name: row.name, providerId: row.providerId, baseUrl: row.baseUrl, source: "builtin" };
    }
  }

  return null;
}

export function duplicateBaseUrlMessage(duplicate) {
  return `Base URL sudah dipakai provider "${duplicate.name}" — pakai provider yang sudah ada, jangan tambah double.`;
}
