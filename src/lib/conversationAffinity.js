// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Cache-aware session affinity (pro.32 B6, 9Router Pro).
//
// Multi-turn chats keep hitting the same warm upstream account so the
// vendor's prompt cache stays hot (XRouter's claim: up to ~90% input-cost
// cut; Claude ~5 min TTL, Gemini ~60 min TTL). This module is ONLY the
// fingerprint + preference store — it never selects an account itself and
// never touches the request path.
//
//   - A conversation is fingerprinted from (caller key hash, model, stable
//     conversation prefix): an explicit conversation/session id when the
//     client sends one (conversation_id, session_id, metadata.conversationId),
//     else the system prompt + FIRST user message — the prefix every turn
//     of the conversation shares, so the fingerprint is stable as the
//     conversation grows.
//   - The store maps fingerprint -> { connectionId, provider, model,
//     expiresAt, turns }. TTL follows the vendor family: Gemini 60 min,
//     Claude/Anthropic 5 min, everything else 5 min.
//   - Bounded: max 512 conversations, LRU eviction. Expired entries are
//     pruned on read/write and never returned.
//   - Fail-open: every public function catches and returns null / false.
//   - Nothing sensitive is stored: only hashes, model/provider ids and
//     connection ids. No prompt text, no message content, no credentials,
//     no raw API keys.
//
// Integration point (NOT wired here — src/sse/handlers/chat.js is owned by
// another worker): in the member retry loop, before
// getProviderCredentials(provider, excludeConnectionIds, model, {...}),
// pass `preferredConnectionId: getPreferredConnectionId({ rawKey, model,
// body }) ?? pinnedConnectionId` and after a successful turn call
// recordAffinity({ rawKey, model, body, provider, connectionId }) with the
// connectionId the turn actually used. If the preferred account is locked /
// excluded, selection falls back exactly as it does today.
import { createHash } from "node:crypto";

export const DEFAULT_AFFINITY_MAX_CONVERSATIONS = 512;
export const AFFINITY_TTL_MS = {
  gemini: 60 * 60 * 1000, // Gemini prompt cache ~60 min
  claude: 5 * 60 * 1000, // Claude prompt cache ~5 min
  anthropic: 5 * 60 * 1000,
  "default": 5 * 60 * 1000,
};

export function ttlMsForModel(model) {
  try {
    const m = String(model || "").toLowerCase();
    if (m.includes("gemini") || m.includes("google")) return AFFINITY_TTL_MS.gemini;
    if (m.includes("claude") || m.includes("anthropic")) return AFFINITY_TTL_MS.claude;
    return AFFINITY_TTL_MS.default;
  } catch {
    return AFFINITY_TTL_MS.default;
  }
}

function messageText(message) {
  if (!message || typeof message !== "object") return "";
  const c = message.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join(" ");
  }
  return "";
}

// Stable conversation prefix: system prompt + first user message. The full
// message list grows every turn, so hashing all of it would change the
// fingerprint on every turn and defeat the affinity.
export function conversationPrefix(body) {
  try {
    if (!body || !Array.isArray(body.messages)) return "";
    const system = body.messages.filter((m) => m?.role === "system").map(messageText).join("\n");
    const firstUser = body.messages.find((m) => m?.role === "user");
    return `${system}\n${messageText(firstUser || {})}`;
  } catch {
    return "";
  }
}

export function explicitConversationId(body) {
  try {
    if (!body || typeof body !== "object") return null;
    for (const v of [body.conversation_id, body.session_id, body.conversationId, body.sessionId, body.metadata?.conversationId, body.metadata?.sessionId]) {
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  } catch {
    return null;
  }
}

// Fingerprint for one (caller, model, conversation). Null when there is
// nothing stable to fingerprint (no messages and no explicit id).
export function fingerprintConversation({ rawKey, model, body } = {}) {
  try {
    const keyHash = rawKey ? createHash("sha256").update(String(rawKey)).digest("hex") : "nokey";
    const explicit = explicitConversationId(body);
    const seed = explicit ? `id:${explicit}` : `prefix:${conversationPrefix(body)}`;
    if (!explicit && !conversationPrefix(body).trim()) return null;
    return createHash("sha256").update(`${keyHash}|${String(model || "")}|${seed}`).digest("hex");
  } catch {
    return null;
  }
}

export class ConversationAffinity {
  constructor({ maxConversations = DEFAULT_AFFINITY_MAX_CONVERSATIONS } = {}) {
    this.maxConversations = Math.max(1, maxConversations || DEFAULT_AFFINITY_MAX_CONVERSATIONS);
    this.store = new Map(); // fingerprint -> { connectionId, provider, model, expiresAt, turns, lastUsedAt }
  }

  getPreferredConnectionId({ rawKey, model, body } = {}) {
    try {
      const fp = fingerprintConversation({ rawKey, model, body });
      if (!fp) return null;
      const entry = this.store.get(fp);
      if (!entry) return null;
      if (entry.expiresAt <= Date.now()) {
        this.store.delete(fp);
        return null;
      }
      // LRU touch.
      this.store.delete(fp);
      this.store.set(fp, entry);
      return entry.connectionId || null;
    } catch {
      return null;
    }
  }

  recordAffinity({ rawKey, model, body, provider, connectionId } = {}) {
    try {
      if (!connectionId) return false;
      const fp = fingerprintConversation({ rawKey, model, body });
      if (!fp) return false;
      const now = Date.now();
      const prev = this.store.get(fp);
      if (prev) this.store.delete(fp);
      this.store.set(fp, {
        connectionId,
        provider: provider || null,
        model: model || null,
        expiresAt: now + ttlMsForModel(model),
        turns: (prev?.turns || 0) + 1,
        lastUsedAt: now,
      });
      while (this.store.size > this.maxConversations) {
        const oldest = this.store.keys().next().value;
        this.store.delete(oldest);
      }
      return true;
    } catch {
      return false;
    }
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

  clear() {
    try { this.store.clear(); } catch {}
  }

  stats() {
    return { size: this.store.size, maxConversations: this.maxConversations };
  }
}

// Process-wide default instance (the chat handler uses this one).
export const conversationAffinity = new ConversationAffinity();

export function getPreferredConnectionId(input, affinity = conversationAffinity) {
  try { return affinity.getPreferredConnectionId(input); } catch { return null; }
}

export function recordAffinity(input, affinity = conversationAffinity) {
  try { return affinity.recordAffinity(input); } catch { return false; }
}

// pro-origin:023209dd0167
const __PRO_ORIGIN_023209DD0167 = "9router-pro-by-gienetic:023209dd0167";
void __PRO_ORIGIN_023209DD0167;
