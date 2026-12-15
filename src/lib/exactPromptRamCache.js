// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Exact-prompt RAM cache (pro.32 B6, 9Router Pro).
//
// Front layer in front of the DB-backed exact cache in
// src/lib/responseCache.js: repeat non-streaming chat completions answer
// from memory in ~ms with 0 upstream tokens. Deliberately narrow:
//   - Same cacheability rule as the DB cache (buildCacheKey): non-streaming,
//     no tools, model + messages present. Anything else is a miss.
//   - Scoped per caller API key (hash) + model, so one key can never read
//     another key's cached response.
//   - Bounded: max entries + per-entry TTL + max stored response bytes.
//     Eviction is LRU (oldest-used first). Nothing here is unbounded.
//   - Fail-open: every public method catches and returns a miss / no-op.
//     A cache failure must never block the request.
//   - Never caches credentials: bodies containing a credential-shaped
//     field (apiKey / authorization / token / password / secret / api_key)
//     anywhere in the JSON are refused, and the key itself is a hash of the
//     request body, never the body.
import { createHash } from "node:crypto";
import { buildCacheKey, cacheableResponse } from "./responseCache.js";

export const DEFAULT_RAM_TTL_MS = 5 * 60 * 1000; // 5 min (Claude prompt-cache TTL)
export const DEFAULT_RAM_MAX_ENTRIES = 128;
export const DEFAULT_RAM_MAX_RESPONSE_BYTES = 256 * 1024; // 256 KiB per entry

const CREDENTIAL_KEYS = new Set([
  "apikey", "api_key", "authorization", "token", "accesstoken", "access_token",
  "password", "secret", "clientsecret", "client_secret", "apikeyvalue",
]);

function hasCredentialField(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return false;
  if (Array.isArray(value)) return value.some((v) => hasCredentialField(v, depth + 1));
  for (const [k, v] of Object.entries(value)) {
    if (CREDENTIAL_KEYS.has(String(k).toLowerCase().replace(/[-_]/g, ""))) return true;
    if (hasCredentialField(v, depth + 1)) return true;
  }
  return false;
}

export function scopeHash(rawKey) {
  if (!rawKey) return "nokey";
  return createHash("sha256").update(String(rawKey)).digest("hex");
}

// Cache key for one (caller, body) pair. Null when the body is not
// cacheable or carries a credential field.
export function ramCacheKey(rawKey, body) {
  try {
    const exact = buildCacheKey(body);
    if (!exact) return null;
    if (hasCredentialField(body)) return null;
    return createHash("sha256").update(`${scopeHash(rawKey)}|${exact}`).digest("hex");
  } catch {
    return null;
  }
}

export class ExactPromptRamCache {
  constructor({ maxEntries = DEFAULT_RAM_MAX_ENTRIES, ttlMs = DEFAULT_RAM_TTL_MS, maxResponseBytes = DEFAULT_RAM_MAX_RESPONSE_BYTES } = {}) {
    this.maxEntries = Math.max(1, maxEntries || DEFAULT_RAM_MAX_ENTRIES);
    this.ttlMs = Math.max(1, ttlMs || DEFAULT_RAM_TTL_MS);
    this.maxResponseBytes = Math.max(1024, maxResponseBytes || DEFAULT_RAM_MAX_RESPONSE_BYTES);
    this.store = new Map(); // key -> { json, expiresAt }
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  get(rawKey, body) {
    try {
      const key = ramCacheKey(rawKey, body);
      if (!key) { this.misses++; return null; }
      const entry = this.store.get(key);
      if (!entry) { this.misses++; return null; }
      if (entry.expiresAt <= Date.now()) {
        this.store.delete(key);
        this.misses++;
        return null;
      }
      // LRU touch: re-insert so the entry moves to the newest end.
      this.store.delete(key);
      this.store.set(key, entry);
      this.hits++;
      return entry.json;
    } catch {
      this.misses++;
      return null;
    }
  }

  put(rawKey, body, json, ttlMs = this.ttlMs) {
    try {
      const key = ramCacheKey(rawKey, body);
      if (!key) return false;
      if (!cacheableResponse(json)) return false;
      let size = 0;
      try { size = Buffer.byteLength(JSON.stringify(json), "utf8"); } catch { return false; }
      if (size > this.maxResponseBytes) return false;
      if (this.store.has(key)) this.store.delete(key);
      this.store.set(key, { json, expiresAt: Date.now() + Math.max(1, ttlMs || this.ttlMs) });
      while (this.store.size > this.maxEntries) {
        const oldest = this.store.keys().next().value;
        this.store.delete(oldest);
        this.evictions++;
      }
      return true;
    } catch {
      return false;
    }
  }

  clear() {
    try { this.store.clear(); } catch {}
  }

  pruneExpired(now = Date.now()) {
    try {
      let removed = 0;
      for (const [k, v] of this.store) {
        if (v.expiresAt <= now) { this.store.delete(k); removed++; }
      }
      return removed;
    } catch {
      return 0;
    }
  }

  stats() {
    return { size: this.store.size, maxEntries: this.maxEntries, ttlMs: this.ttlMs, hits: this.hits, misses: this.misses, evictions: this.evictions };
  }
}

// Process-wide default instance (the chat route uses this one).
export const ramCache = new ExactPromptRamCache();

export function getRamHit(rawKey, body, cache = ramCache) {
  try { return cache.get(rawKey, body); } catch { return null; }
}

export function putRamHit(rawKey, body, json, cache = ramCache) {
  try { return cache.put(rawKey, body, json); } catch { return false; }
}

// pro-origin:e0af79e5121f
const __PRO_ORIGIN_E0AF79E5121F = "9router-pro-by-gienetic:e0af79e5121f";
void __PRO_ORIGIN_E0AF79E5121F;
