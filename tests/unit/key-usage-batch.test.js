// getKeysUsageBatch (audit GET /api/keys N+1): one scan must produce
// results identical to the per-key helpers (quotaUsed / tpmUsed /
// dailySpentUsd) plus lastUsedAt/lastIp, for hashed and plaintext keys.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let driver;
let quotaRepo;
let apiKeyUtils;

const KEY_A = "sk-aaaa1111-bbbb2222-cccc3333";
const KEY_B = "krizen-a3737-73738-36377-37377";

async function seed(apiKey, prompt, completion, cost, ts, meta = {}) {
  const db = await driver.getAdapter();
  db.run(
    `INSERT INTO usageHistory(timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta, requestId) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [ts, "dahl", "deepseek", null, apiKey, "/v1/chat/completions", prompt, completion, cost, "ok", "{}", JSON.stringify(meta), null]
  );
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-key-batch-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  driver = await import("../../src/lib/db/driver.js");
  await driver.getAdapter();
  quotaRepo = await import("../../src/lib/db/repos/keyQuotaRepo.js");
  apiKeyUtils = await import("../../src/shared/utils/apiKey.js");
  const now = new Date();
  const old = new Date(now.getTime() - 48 * 3600 * 1000).toISOString();
  await seed(KEY_A, 10, 5, 0.5, old, { clientIp: "1.1.1.1" });
  await seed(KEY_A, 100, 50, 0.01, now.toISOString(), { clientIp: "2.2.2.2" });
  await seed(KEY_B, 7, 3, 0.2, now.toISOString());
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("getKeysUsageBatch", () => {
  it("matches per-key helpers for hashed + plaintext keys, with last used/IP", async () => {
    const hashedA = apiKeyUtils.hashApiKey(KEY_A);
    const batch = await quotaRepo.getKeysUsageBatch([
      { id: "a", rawKey: hashedA, quota: { enabled: true, limit: 1000, windowHours: 24 }, limits: { tpm: 60000 }, dailyCapUsd: 5 },
      { id: "b", rawKey: KEY_B, quota: { enabled: true, limit: 1000, windowHours: 0 }, limits: null, dailyCapUsd: null },
      { id: "c", rawKey: apiKeyUtils.hashApiKey("sk-never-used-0000"), quota: null, limits: null, dailyCapUsd: null },
    ]);
    const a = batch.get("a");
    expect(a.quotaUsed).toBe(await quotaRepo.getKeyUsageInWindow(hashedA, 24));
    expect(a.quotaUsed).toBe(150);
    expect(a.tpmUsed).toBe(150);
    expect(a.dailySpentUsd).toBeCloseTo(0.01, 6);
    expect(a.lastIp).toBe("2.2.2.2");
    expect(a.lastUsedAt).toBeTruthy();
    const b = batch.get("b");
    expect(b.quotaUsed).toBe(10);
    expect(b.tpmUsed).toBe(0);
    expect(b.dailySpentUsd).toBe(0);
    expect(b.lastIp).toBeNull();
    const c = batch.get("c");
    expect(a.requestsToday).toBe(1);
    expect(b.requestsToday).toBe(1);
    expect(await quotaRepo.getKeyRequestsToday(hashedA)).toBe(1);
    expect(c).toEqual({ quotaUsed: 0, tpmUsed: 0, dailySpentUsd: 0, requestsToday: 0, lastUsedAt: null, lastIp: null });
  });
});
