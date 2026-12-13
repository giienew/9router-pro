// Usage/analytics audit regressions:
// - by-key breakdown must attribute plaintext usageHistory rows to a key
//   whose stored value is now a hash (same bug class keyQuotaRepo fixed).
// - stats byApiKey keyName must resolve through the stored hash, and
//   byAccount must not collapse every model of a connection into the
//   last-seen model bucket.
// - saveRequestUsage must not persist negative tokens/cost or a garbage
//   timestamp (unprunable row + NaN dateKey rollup).
// - maintenance must survive a non-numeric retentionDays and prune in
//   bounded batches.
// - latency stats read provider/latency without parsing full detail blobs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let driver;
let usageRepo;
let apiKeyUtils;
let maintenance;
let latency;

const PLAIN = "sk-testkey-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-1234abcd";
const OTHER = "sk-otherkey-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-5678efgh";

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-usage-audit-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  driver = await import("../../src/lib/db/driver.js");
  const db = await driver.getAdapter();
  usageRepo = await import("../../src/lib/db/repos/usageRepo.js");
  apiKeyUtils = await import("../../src/shared/utils/apiKey.js");
  maintenance = await import("../../src/lib/db/maintenance.js");
  latency = await import("../../src/lib/latencyStats.js");

  // Stored key row: hashed at rest, named — stats must resolve the name.
  db.run(
    `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt) VALUES(?, ?, ?, ?, 1, ?)`,
    ["k1", apiKeyUtils.hashApiKey(PLAIN), "Daffa Key", "m1", new Date().toISOString()]
  );

  const now = new Date().toISOString();
  const seed = (apiKey, model, prompt, completion, cost, endpoint = "/v1/chat/completions") =>
    db.run(
      `INSERT INTO usageHistory(timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, requestId) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [now, "dahl", model, "conn1", apiKey, endpoint, prompt, completion, cost, "ok", "{}", "{}", null]
    );
  seed(PLAIN, "deepseek", 100, 50, 0.01);
  seed(PLAIN, "glm", 200, 100, 0.02, "/v1/embeddings");
  seed(OTHER, "deepseek", 1000, 500, 0.5);
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("getKeyUsageBreakdown hashed attribution", () => {
  it("stored hash attributes the plaintext rows, other key excluded", async () => {
    const hashed = apiKeyUtils.hashApiKey(PLAIN);
    const out = await usageRepo.getKeyUsageBreakdown({ rawKey: hashed });
    expect(out.totals.requests).toBe(2);
    expect(out.totals.promptTokens).toBe(300);
    expect(out.totals.completionTokens).toBe(150);
    expect(out.totals.cost).toBeCloseTo(0.03, 6);
    expect(out.byModel.map((m) => m.model).sort()).toEqual(["deepseek", "glm"]);
    expect(out.byProvider).toHaveLength(1);
    expect(out.byProvider[0].provider).toBe("dahl");
    expect(out.byEndpoint.map((e) => e.endpoint).sort()).toEqual(["/v1/chat/completions", "/v1/embeddings"]);
    // No secret material anywhere in the payload.
    expect(JSON.stringify(out)).not.toContain(PLAIN);
    expect(JSON.stringify(out)).not.toContain(hashed);
  });

  it("plaintext and all-keys paths unchanged", async () => {
    const plain = await usageRepo.getKeyUsageBreakdown({ rawKey: PLAIN });
    expect(plain.totals.requests).toBe(2);
    const all = await usageRepo.getKeyUsageBreakdown({});
    expect(all.totals.requests).toBe(3);
    expect(all.totals.promptTokens).toBe(1300);
  });
});

describe("getUsageStats attribution", () => {
  it("resolves keyName through the stored hash (24h live path)", async () => {
    const stats = await usageRepo.getUsageStats("24h");
    const entries = Object.values(stats.byApiKey);
    const mine = entries.filter((e) => e.keyName === "Daffa Key");
    expect(mine.reduce((s, e) => s + e.requests, 0)).toBe(2);
    expect(JSON.stringify(stats.byApiKey)).not.toContain(PLAIN);
  });

  it("byAccount splits models of one connection (daily rollup path)", async () => {
    await usageRepo.saveRequestUsage({
      provider: "dahl", model: "model-a", connectionId: "connX", apiKey: PLAIN,
      tokens: { prompt_tokens: 10, completion_tokens: 5 }, endpoint: "/v1/chat/completions",
      status: "ok", requestId: "audit-acct-a",
    });
    await usageRepo.saveRequestUsage({
      provider: "dahl", model: "model-b", connectionId: "connX", apiKey: PLAIN,
      tokens: { prompt_tokens: 20, completion_tokens: 7 }, endpoint: "/v1/chat/completions",
      status: "ok", requestId: "audit-acct-b",
    });
    const stats = await usageRepo.getUsageStats("7d");
    const acct = Object.values(stats.byAccount).filter((a) => a.connectionId === "connX");
    expect(acct.map((a) => a.rawModel).sort()).toEqual(["model-a", "model-b"]);
    expect(acct.find((a) => a.rawModel === "model-a").promptTokens).toBe(10);
    expect(acct.find((a) => a.rawModel === "model-b").promptTokens).toBe(20);
    // Daily bucket path also resolves the hashed key's name.
    const mine = Object.values(stats.byApiKey).filter((e) => e.keyName === "Daffa Key");
    expect(mine.reduce((s, e) => s + e.requests, 0)).toBe(2);
  });
});

describe("saveRequestUsage sanitization", () => {
  it("clamps negative tokens/cost and repairs a garbage timestamp", async () => {
    await usageRepo.saveRequestUsage({
      provider: "dahl", model: "sanitize-model", connectionId: "connY", apiKey: ` ${PLAIN} `,
      timestamp: "not-a-date",
      tokens: { prompt_tokens: -50, completion_tokens: 10, cached_tokens: -3 },
      costOverride: -2, endpoint: "/v1/chat/completions", status: "ok",
      requestId: "audit-sanitize-1",
    });
    const db = await driver.getAdapter();
    const row = db.get(`SELECT timestamp, apiKey, promptTokens, completionTokens, cost FROM usageHistory WHERE requestId = ?`, ["audit-sanitize-1"]);
    expect(row.promptTokens).toBe(0);
    expect(row.completionTokens).toBe(10);
    expect(row.cost).toBe(0);
    expect(row.apiKey).toBe(PLAIN);
    expect(Number.isNaN(Date.parse(row.timestamp))).toBe(false);
    const badDay = db.get(`SELECT dateKey FROM usageDaily WHERE dateKey LIKE 'NaN%'`);
    expect(badDay == null).toBe(true);
  });
});

describe("maintenance retention", () => {
  it("non-numeric retentionDays falls back instead of throwing", async () => {
    const calls = [];
    const fake = { run(sql) { calls.push(sql); return { changes: sql === "VACUUM" ? 0 : 1 }; } };
    const out = await maintenance.runMaintenance(fake, { retentionDays: "garbage" });
    expect(out.cutoff).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(out.prunedUsage).toBe(1);
  });

  it("prunes in bounded batches until a short batch", async () => {
    let usageCalls = 0;
    const fake = {
      run(sql) {
        if (sql === "VACUUM") return { changes: 0 };
        if (sql.includes("usageHistory")) { usageCalls++; return { changes: usageCalls === 1 ? 10000 : 5 }; }
        return { changes: 0 };
      },
    };
    const out = await maintenance.runMaintenance(fake, { retentionDays: 90 });
    expect(usageCalls).toBe(2);
    expect(out.prunedUsage).toBe(10005);
  });
});

describe("latency stats query", () => {
  it("reads totals/ttft/provider from stored details", async () => {
    const db = await driver.getAdapter();
    const now = new Date().toISOString();
    const insert = (id, provider, total, ttft) => db.run(
      `INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?)`,
      [id, now, provider, "m", "c", "ok", JSON.stringify({ provider, latency: { total, ttft }, request: { messages: ["x".repeat(5000)] } })]
    );
    insert("lat-1", "dahl", 100, 10);
    insert("lat-2", "dahl", 300, 30);
    insert("lat-3", "glm", 200, 0);
    const stats = await latency.getLatencyStats(db, null);
    expect(stats.samples).toBe(3);
    expect(stats.total.p50).toBe(200);
    expect(stats.byProvider.dahl.samples).toBe(2);
    expect(stats.byProvider.glm.samples).toBe(1);
  });
});
