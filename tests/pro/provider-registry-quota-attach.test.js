// 9Router Pro: built-in registry for existing lanes (freepi et al.),
// per-API-key quota parsing, and custom-node -> built-in attach.
// Run: npx vitest run pro/provider-registry-quota-attach.test.js (from tests/)
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import REGISTRY from "../../open-sse/providers/registry/index.js";
import { parseOpenAICompatibleQuota } from "../../open-sse/services/usage/openaiCompatible.js";
import { canonicalizeCustomProviders } from "../../src/lib/db/providerCanonicalize.js";
import { findDuplicateBaseUrl } from "../../src/lib/providerBaseUrlDedupe.js";

const NEW_IDS = [
  "freepi", "malibu", "maikaverse", "bansos-gratis", "ascnd", "qzgo",
  "100ms", "60db", "cantrustai", "gonka", "oneover", "oxion", "poenix",
  "regolo", "smartsproxy",
];

describe("registry lanes", () => {
  it("registers every lane with icon, models, fetcher and quota flags", () => {
    for (const id of NEW_IDS) {
      const entry = REGISTRY.find((r) => r.id === id);
      expect(entry, id).toBeTruthy();
      expect(entry.category).toBe("apikey");
      expect(entry.transport.baseUrl).toMatch(/\/chat\/completions$/);
      expect(entry.models.length).toBeGreaterThan(0);
      expect(entry.modelsFetcher?.type).toBe("openai");
      expect(entry.passthroughModels).toBe(true);
      expect(entry.features).toEqual({ usage: true, usageApikey: true });
      const icon = path.join(process.cwd(), "..", "public", "providers", `${id}.png`);
      expect(fs.existsSync(icon), `${id} icon`).toBe(true);
      expect(fs.statSync(icon).size).toBeGreaterThan(500);
    }
  });

  it("duplicate base URL resolves to the built-in provider", () => {
    const dup = findDuplicateBaseUrl("https://inference.freepi.ai/v1", { nodes: [] });
    expect(dup?.source).toBe("builtin");
    expect(dup?.providerId).toBe("freepi");
  });
});

describe("per-key quota parser", () => {
  it("parses Malibu daily window", () => {
    const parsed = parseOpenAICompatibleQuota({
      daily_tokens_used: 250000,
      daily_tokens_limit: 1000000,
      daily_tokens_remaining: 750000,
    });
    expect(parsed.quotas["Daily tokens"].remaining).toBe(750000);
    expect(parsed.quotas["Daily tokens"].remainingPercentage).toBe(75);
  });

  it("parses New API token quota", () => {
    const parsed = parseOpenAICompatibleQuota({
      success: true,
      data: { total_granted: 500000000, total_used: 125000000, total_available: 375000000, unlimited_quota: false },
    });
    expect(parsed.quotas.Quota.remaining).toBe(375000000);
    expect(parsed.quotas.Quota.remainingPercentage).toBe(75);
  });

  it("parses billing and balance shapes, rejects unknown payloads", () => {
    const billing = parseOpenAICompatibleQuota({ hard_limit_usd: 100, total_usage: 2500 });
    expect(billing.quotas.Billing.used).toBe(25);
    expect(billing.quotas.Billing.remaining).toBe(75);
    const balance = parseOpenAICompatibleQuota({ balance: 12.5, currency: "USD" });
    expect(balance.quotas.Balance.remaining).toBe(12.5);
    expect(parseOpenAICompatibleQuota({ hello: "world" })).toBeNull();
    expect(parseOpenAICompatibleQuota(null)).toBeNull();
  });
});

function makeAdapter() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE providerNodes (id TEXT PRIMARY KEY, type TEXT, name TEXT, data TEXT, createdAt TEXT, updatedAt TEXT);
    CREATE TABLE providerConnections (id TEXT PRIMARY KEY, provider TEXT, authType TEXT, name TEXT, email TEXT, priority INTEGER, isActive INTEGER, data TEXT, createdAt TEXT, updatedAt TEXT);
    CREATE TABLE kv (scope TEXT, key TEXT, value TEXT, PRIMARY KEY (scope, key));
    CREATE TABLE settings (id INTEGER PRIMARY KEY, data TEXT);
    CREATE TABLE combos (id TEXT PRIMARY KEY, name TEXT, kind TEXT, models TEXT, createdAt TEXT, updatedAt TEXT);
  `);
  return {
    db,
    run: (sql, params = []) => db.prepare(sql).run(...params),
    get: (sql, params = []) => db.prepare(sql).get(...params),
    all: (sql, params = []) => db.prepare(sql).all(...params),
    exec: (sql) => db.exec(sql),
    transaction: (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } },
  };
}

describe("custom node attach to built-in", () => {
  it("moves connections/models/settings/combos and deletes the node, idempotently", () => {
    const a = makeAdapter();
    const now = new Date().toISOString();
    a.run(`INSERT INTO providerNodes VALUES(?,?,?,?,?,?)`, [
      "openai-compatible-chat-aaa", "openai-compatible", "freepi",
      JSON.stringify({ prefix: "freepi", apiType: "chat", baseUrl: "https://inference.freepi.ai/v1" }), now, now,
    ]);
    a.run(`INSERT INTO providerNodes VALUES(?,?,?,?,?,?)`, [
      "openai-compatible-chat-bbb", "openai-compatible", "oxion",
      JSON.stringify({ prefix: "model", apiType: "chat", baseUrl: "https://oxionai.com/v1" }), now, now,
    ]);
    a.run(`INSERT INTO providerConnections VALUES(?,?,?,?,?,?,?,?,?,?)`, [
      "conn1", "openai-compatible-chat-aaa", "apikey", "Key 1", null, 1, 1,
      JSON.stringify({ apiKey: "enc", providerSpecificData: { baseUrl: "https://inference.freepi.ai/v1", prefix: "freepi", proxyPoolId: "pool1" } }), now, now,
    ]);
    a.run(`INSERT INTO kv VALUES('customModels',?,?)`, [
      "openai-compatible-chat-aaa|deepseek-v4.1-flash|llm",
      JSON.stringify({ id: "deepseek-v4.1-flash", providerAlias: "openai-compatible-chat-aaa", type: "llm" }),
    ]);
    a.run(`INSERT INTO kv VALUES('disabledModels',?,?)`, [
      "openai-compatible-chat-aaa", JSON.stringify(["old-model"]),
    ]);
    a.run(`INSERT INTO settings VALUES(1,?)`, [
      JSON.stringify({ providerStrategies: { "openai-compatible-chat-aaa": { fallbackStrategy: "9router-pro" } } }),
    ]);
    a.run(`INSERT INTO combos VALUES(?,?,?,?,?,?)`, [
      "combo1", "uncensoreds_models", null,
      JSON.stringify(["freepi/deepseek-v4.1-flash", "model/claude-opus-5.5"]), now, now,
    ]);
    a.run(`INSERT INTO kv VALUES('promptInjections','variants',?)`, [
      JSON.stringify({ jb: { model: "openai-compatible-chat-aaa/deepseek-v4.1-flash", content: "keep me" } }),
    ]);

    const result = canonicalizeCustomProviders(a);
    expect(result).toEqual({ moved: 2, connections: 1 });
    expect(a.all(`SELECT id FROM providerNodes`)).toEqual([]);
    const conn = a.get(`SELECT provider, data FROM providerConnections WHERE id='conn1'`);
    expect(conn.provider).toBe("freepi");
    const psd = JSON.parse(conn.data).providerSpecificData;
    expect(psd.baseUrl).toBeUndefined();
    expect(psd.proxyPoolId).toBe("pool1");
    expect(a.get(`SELECT key FROM kv WHERE scope='customModels'`).key)
      .toBe("freepi|deepseek-v4.1-flash|llm");
    expect(JSON.parse(a.get(`SELECT value FROM kv WHERE scope='disabledModels' AND key='freepi'`).value))
      .toEqual(["old-model"]);
    const settings = JSON.parse(a.get(`SELECT data FROM settings WHERE id=1`).data);
    expect(settings.providerStrategies.freepi.fallbackStrategy).toBe("9router-pro");
    expect(JSON.parse(a.get(`SELECT models FROM combos WHERE id='combo1'`).models))
      .toEqual(["freepi/deepseek-v4.1-flash", "oxion/claude-opus-5.5"]);
    const variants = JSON.parse(a.get(`SELECT value FROM kv WHERE scope='promptInjections'`).value);
    expect(variants.jb.model).toBe("freepi/deepseek-v4.1-flash");
    expect(variants.jb.content).toBe("keep me");

    // Idempotent second boot.
    expect(canonicalizeCustomProviders(a)).toEqual({ moved: 0, connections: 0 });
  });

  it("never attaches an OpenAI-format node to a Claude-format provider", () => {
    const a = makeAdapter();
    const now = new Date().toISOString();
    a.run(`INSERT INTO providerNodes VALUES(?,?,?,?,?,?)`, [
      "openai-compatible-chat-ddd", "openai-compatible", "anthropic-oai",
      JSON.stringify({ prefix: "ao", apiType: "chat", baseUrl: "https://api.anthropic.com/v1" }), now, now,
    ]);
    expect(canonicalizeCustomProviders(a).moved).toBe(0);
    expect(a.all(`SELECT id FROM providerNodes`).length).toBe(1);
  });

  it("LIKE wildcards in a node id do not move another provider's custom models", () => {
    const a = makeAdapter();
    const now = new Date().toISOString();
    a.run(`INSERT INTO providerNodes VALUES(?,?,?,?,?,?)`, [
      "legacy_node", "openai-compatible", "freepi",
      JSON.stringify({ prefix: "freepi", apiType: "chat", baseUrl: "https://inference.freepi.ai/v1" }), now, now,
    ]);
    a.run(`INSERT INTO kv VALUES('customModels',?,?)`, [
      "legacyXnode|other-model|llm",
      JSON.stringify({ id: "other-model", providerAlias: "legacyXnode", type: "llm" }),
    ]);
    expect(canonicalizeCustomProviders(a).moved).toBe(1);
    // The other provider's row survives untouched.
    expect(a.get(`SELECT key FROM kv WHERE scope='customModels'`).key)
      .toBe("legacyXnode|other-model|llm");
  });

  it("never attaches community or embedding nodes", () => {
    const a = makeAdapter();
    const now = new Date().toISOString();
    a.run(`INSERT INTO providerNodes VALUES(?,?,?,?,?,?)`, [
      "custom-embedding-ccc", "custom-embedding", "freepi-emb",
      JSON.stringify({ prefix: "fe", baseUrl: "https://inference.freepi.ai/v1" }), now, now,
    ]);
    expect(canonicalizeCustomProviders(a).moved).toBe(0);
    expect(a.all(`SELECT id FROM providerNodes`).length).toBe(1);
  });
});
