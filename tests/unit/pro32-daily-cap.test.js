// pro.32 B7 — per-key daily spend cap (DB-backed).
// Run: ./tests/node_modules/.bin/vitest run --config tests/vitest.config.js unit/pro32-daily-cap.test.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
let dailyCap;
let admission;

function fakeRequest(key) {
  return {
    url: "http://x/v1/chat/completions",
    headers: new Headers(key ? { authorization: `Bearer ${key}` } : {}),
    json: async () => ({ model: "test/m" }),
  };
}

async function seedSpend(keyValue, usd, when = new Date()) {
  await db.saveRequestUsage({
    provider: "p", model: "m", apiKey: keyValue,
    tokens: { prompt_tokens: 10, completion_tokens: 0 },
    costOverride: usd,
    timestamp: when.toISOString(),
    requestId: `pro32-${Math.random().toString(36).slice(2)}`,
  });
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-pro32-daily-cap-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  dailyCap = await import("@/lib/dailySpendCap.js");
  admission = await import("../../src/sse/services/keyAdmission.js");
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("daily spend cap", () => {
  it("cleanDailyCap accepts positive numbers and clears on null/0/garbage", () => {
    expect(dailyCap.cleanDailyCap(5)).toBe(5);
    expect(dailyCap.cleanDailyCap("2.5")).toBe(2.5);
    expect(dailyCap.cleanDailyCap(null)).toBeNull();
    expect(dailyCap.cleanDailyCap(0)).toBeNull();
    expect(dailyCap.cleanDailyCap(-1)).toBeNull();
    expect(dailyCap.cleanDailyCap("abc")).toBeNull();
  });

  it("utcDayStart is midnight UTC", () => {
    expect(dailyCap.utcDayStart(new Date("2026-12-02T15:30:00+07:00"))).toBe("2026-12-02T00:00:00.000Z");
  });

  it("blocks at the cap, admits under it, and ignores yesterday's spend", async () => {
    const key = await db.createApiKey("daily-cap-test", "m-daily-cap-test");
    await dailyCap.setDailyCap(key.id, 1);
    expect(await dailyCap.getDailyCap(key.id)).toBe(1);

    await seedSpend(key.key, 0.6);
    let verdict = await dailyCap.checkDailyCap(key.id, key.key);
    expect(verdict.blocked).toBe(false);
    expect(verdict.spent).toBeCloseTo(0.6);

    await seedSpend(key.key, 0.5);
    verdict = await dailyCap.checkDailyCap(key.id, key.key);
    expect(verdict.blocked).toBe(true);
    expect(verdict.spent).toBeCloseTo(1.1);
    expect(verdict.cap).toBe(1);

    // Yesterday's $5 does not count toward today.
    const key2 = await db.createApiKey("daily-cap-yesterday", "m-daily-cap-yesterday");
    await dailyCap.setDailyCap(key2.id, 1);
    const yesterday = new Date(Date.now() - 26 * 3600 * 1000);
    await seedSpend(key2.key, 5, yesterday);
    expect((await dailyCap.checkDailyCap(key2.id, key2.key)).blocked).toBe(false);
    expect(await dailyCap.getDailySpend(key2.id, key2.key)).toBe(0);

    // Clearing the cap re-admits.
    await dailyCap.setDailyCap(key.id, null);
    expect(await dailyCap.getDailyCap(key.id)).toBeNull();
    expect((await dailyCap.checkDailyCap(key.id, key.key)).blocked).toBe(false);
  });

  it("admitKey rejects an over-cap key with a 429 daily-cap message", async () => {
    const key = await db.createApiKey("daily-cap-admit", "m-daily-cap-admit");
    await dailyCap.setDailyCap(key.id, 1);
    await seedSpend(key.key, 2);
    const over = await admission.admitKey(fakeRequest(key.key));
    expect(over?.response?.status).toBe(429);
    const text = await over.response.text();
    expect(text).toMatch(/Batas pengeluaran harian API key Anda telah tercapai/);

    const key2 = await db.createApiKey("daily-cap-admit-ok", "m-daily-cap-admit-ok");
    await dailyCap.setDailyCap(key2.id, 10);
    await seedSpend(key2.key, 0.25);
    const under = await admission.admitKey(fakeRequest(key2.key));
    expect(under?.response).toBeUndefined();
    if (under?.release) under.release();
  });
});
