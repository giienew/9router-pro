// pro.32 B6 — bounded exact-prompt RAM cache + conversation affinity.
// Run: ./tests/node_modules/.bin/vitest run --config tests/vitest.config.js unit/pro32-ram-cache-affinity.test.js
import { describe, it, expect } from "vitest";
import { ExactPromptRamCache, ramCacheKey, DEFAULT_RAM_MAX_ENTRIES } from "@/lib/exactPromptRamCache.js";
import { ConversationAffinity, fingerprintConversation, ttlMsForModel } from "@/lib/conversationAffinity.js";

const body = {
  model: "openai/gpt-4o",
  messages: [{ role: "user", content: "hello" }],
  temperature: 0.7,
};
const okResponse = { choices: [{ message: { role: "assistant", content: "hi" } }] };

describe("exact-prompt RAM cache", () => {
  it("hits on an identical repeat, misses on a different prompt", () => {
    const cache = new ExactPromptRamCache();
    expect(cache.get("sk-a", body)).toBeNull();
    expect(cache.put("sk-a", body, okResponse)).toBe(true);
    expect(cache.get("sk-a", body)).toEqual(okResponse);
    expect(cache.get("sk-a", { ...body, messages: [{ role: "user", content: "bye" }] })).toBeNull();
  });

  it("is scoped per caller key — one key never reads another's entry", () => {
    const cache = new ExactPromptRamCache();
    cache.put("sk-a", body, okResponse);
    expect(cache.get("sk-b", body)).toBeNull();
    expect(cache.get("sk-a", body)).toEqual(okResponse);
  });

  it("expires entries after TTL", async () => {
    const cache = new ExactPromptRamCache({ ttlMs: 30 });
    cache.put("sk-a", body, okResponse);
    expect(cache.get("sk-a", body)).toEqual(okResponse);
    await new Promise((r) => setTimeout(r, 50));
    expect(cache.get("sk-a", body)).toBeNull();
  });

  it("evicts least-recently-used entries past the size cap", () => {
    const cache = new ExactPromptRamCache({ maxEntries: 2 });
    const b1 = { ...body, messages: [{ role: "user", content: "one" }] };
    const b2 = { ...body, messages: [{ role: "user", content: "two" }] };
    const b3 = { ...body, messages: [{ role: "user", content: "three" }] };
    cache.put("sk-a", b1, okResponse);
    cache.put("sk-a", b2, okResponse);
    cache.get("sk-a", b1); // touch b1 so b2 is the LRU victim
    cache.put("sk-a", b3, okResponse);
    expect(cache.stats().size).toBe(2);
    expect(cache.get("sk-a", b2)).toBeNull();
    expect(cache.get("sk-a", b1)).toEqual(okResponse);
    expect(cache.get("sk-a", b3)).toEqual(okResponse);
  });

  it("refuses streaming, tool calls, and credential-bearing bodies", () => {
    const cache = new ExactPromptRamCache();
    expect(cache.put("sk-a", { ...body, stream: true }, okResponse)).toBe(false);
    expect(cache.put("sk-a", { ...body, tools: [] }, okResponse)).toBe(false);
    expect(cache.put("sk-a", { ...body, apiKey: "sk-secret" }, okResponse)).toBe(false);
    expect(cache.put("sk-a", { ...body, metadata: { token: "x" } }, okResponse)).toBe(false);
    expect(ramCacheKey("sk-a", { ...body, password: "x" })).toBeNull();
    expect(cache.stats().size).toBe(0);
  });

  it("refuses oversize and non-choice responses", () => {
    const cache = new ExactPromptRamCache({ maxResponseBytes: 1024 });
    const big = { choices: [{ message: { content: "x".repeat(5000) } }] };
    expect(cache.put("sk-a", body, big)).toBe(false);
    expect(cache.put("sk-a", body, { error: "boom" })).toBe(false);
    expect(cache.put("sk-a", body, { choices: [] })).toBe(false);
    expect(cache.stats().size).toBe(0);
  });

  it("is fail-open: a throwing store never throws to the caller", () => {
    const cache = new ExactPromptRamCache();
    cache.store = null; // sabotage the backing store
    expect(() => cache.get("sk-a", body)).not.toThrow();
    expect(cache.get("sk-a", body)).toBeNull();
    expect(cache.put("sk-a", body, okResponse)).toBe(false);
  });

  it("default instance honours the documented caps", () => {
    expect(DEFAULT_RAM_MAX_ENTRIES).toBeGreaterThan(0);
    expect(DEFAULT_RAM_MAX_ENTRIES).toBeLessThanOrEqual(1000);
  });
});

describe("conversation affinity", () => {
  const turn1 = { model: "claude/sonnet", messages: [{ role: "system", content: "be brief" }, { role: "user", content: "hi there" }] };
  const turn2 = { ...turn1, messages: [...turn1.messages, { role: "assistant", content: "hey" }, { role: "user", content: "and then?" }] };

  it("fingerprints are stable as a conversation grows, and differ per conversation", () => {
    const a = fingerprintConversation({ rawKey: "sk-a", model: turn1.model, body: turn1 });
    const b = fingerprintConversation({ rawKey: "sk-a", model: turn1.model, body: turn2 });
    expect(a).toBeTruthy();
    expect(a).toBe(b);
    const other = fingerprintConversation({ rawKey: "sk-a", model: turn1.model, body: { ...turn1, messages: [{ role: "user", content: "different start" }] } });
    expect(other).not.toBe(a);
    const otherKey = fingerprintConversation({ rawKey: "sk-b", model: turn1.model, body: turn1 });
    expect(otherKey).not.toBe(a);
  });

  it("prefers an explicit conversation id over the message prefix", () => {
    const withId = fingerprintConversation({ rawKey: "sk-a", model: "m", body: { conversation_id: "conv-1", messages: turn1.messages } });
    const sameIdOtherPrefix = fingerprintConversation({ rawKey: "sk-a", model: "m", body: { conversation_id: "conv-1", messages: [{ role: "user", content: "totally different" }] } });
    expect(withId).toBe(sameIdOtherPrefix);
  });

  it("records a warm account and returns it for the next turn", () => {
    const affinity = new ConversationAffinity();
    expect(affinity.getPreferredConnectionId({ rawKey: "sk-a", model: turn1.model, body: turn1 })).toBeNull();
    expect(affinity.recordAffinity({ rawKey: "sk-a", model: turn1.model, body: turn1, provider: "dahl", connectionId: "conn-7" })).toBe(true);
    expect(affinity.getPreferredConnectionId({ rawKey: "sk-a", model: turn1.model, body: turn2 })).toBe("conn-7");
    expect(affinity.stats().size).toBe(1);
  });

  it("uses the vendor TTL: Gemini 60 min, Claude 5 min", () => {
    expect(ttlMsForModel("google/gemini-2.5-flash")).toBe(60 * 60 * 1000);
    expect(ttlMsForModel("claude/sonnet-4")).toBe(5 * 60 * 1000);
    expect(ttlMsForModel("openai/gpt-4o")).toBe(5 * 60 * 1000);
  });

  it("expires entries and never returns a stale account", () => {
    const affinity = new ConversationAffinity();
    affinity.recordAffinity({ rawKey: "sk-a", model: turn1.model, body: turn1, provider: "dahl", connectionId: "conn-7" });
    expect(affinity.pruneExpired(Date.now() + 6 * 60 * 1000)).toBe(1);
    expect(affinity.getPreferredConnectionId({ rawKey: "sk-a", model: turn1.model, body: turn1 })).toBeNull();
  });

  it("evicts the oldest conversation past the cap and stores no prompt text", () => {
    const affinity = new ConversationAffinity({ maxConversations: 2 });
    const mk = (text) => ({ model: "m", messages: [{ role: "user", content: text }] });
    affinity.recordAffinity({ rawKey: "sk-a", model: "m", body: mk("alpha secret phrase"), provider: "p", connectionId: "c1" });
    affinity.recordAffinity({ rawKey: "sk-a", model: "m", body: mk("beta"), provider: "p", connectionId: "c2" });
    affinity.recordAffinity({ rawKey: "sk-a", model: "m", body: mk("gamma"), provider: "p", connectionId: "c3" });
    expect(affinity.stats().size).toBe(2);
    expect(affinity.getPreferredConnectionId({ rawKey: "sk-a", model: "m", body: mk("alpha secret phrase") })).toBeNull();
    for (const entry of affinity.store.values()) {
      expect(JSON.stringify(entry)).not.toContain("secret phrase");
      expect(JSON.stringify(entry)).not.toContain("sk-a");
    }
  });

  it("is fail-open on garbage input", () => {
    const affinity = new ConversationAffinity();
    expect(fingerprintConversation({})).toBeNull();
    expect(affinity.getPreferredConnectionId({})).toBeNull();
    expect(affinity.recordAffinity({})).toBe(false);
  });
});
