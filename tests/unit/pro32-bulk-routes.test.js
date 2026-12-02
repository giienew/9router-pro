// pro.32 B7 — bulk-edit routes (mocked stores; the route logic is under test).
// Run: ./tests/node_modules/.bin/vitest run --config tests/vitest.config.js unit/pro32-bulk-routes.test.js
import { describe, it, expect, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  json: vi.fn((body, init) => ({ status: init?.status || 200, body })),
  addCustomModel: vi.fn(async (m) => m),
  deleteCustomModel: vi.fn(async () => true),
  getApiKeys: vi.fn(async () => [
    { id: "k1", name: "seller", key: "sk-test-1" },
    { id: "k2", name: "free", key: "sk-test-2" },
  ]),
  getApiKeyById: vi.fn(async (id) => (id === "k1" || id === "k2" ? { id, name: id } : null)),
  deleteApiKey: vi.fn(async () => true),
  getAllDailyCaps: vi.fn(async () => ({ k1: 5 })),
  getDailySpend: vi.fn(async (id) => (id === "k1" ? 1.25 : 0)),
  setDailyCap: vi.fn(async (_id, v) => v),
  deleteDailyCap: vi.fn(async () => null),
  utcDayStart: () => "2026-12-02T00:00:00.000Z",
  cleanDailyCap: (v) => (v === null || v === undefined ? null : Number(v) > 0 ? Number(v) : null),
}));

vi.mock("next/server", () => ({ NextResponse: { json: routeMocks.json } }));
vi.mock("@/models", () => ({
  addCustomModel: routeMocks.addCustomModel,
  deleteCustomModel: routeMocks.deleteCustomModel,
}));
vi.mock("@/lib/localDb", () => ({
  getApiKeys: routeMocks.getApiKeys,
  getApiKeyById: routeMocks.getApiKeyById,
  deleteApiKey: routeMocks.deleteApiKey,
}));
vi.mock("@/lib/dailySpendCap.js", () => ({
  getDailyCap: vi.fn(async () => null),
  getAllDailyCaps: routeMocks.getAllDailyCaps,
  setDailyCap: routeMocks.setDailyCap,
  deleteDailyCap: routeMocks.deleteDailyCap,
  getDailySpend: routeMocks.getDailySpend,
  utcDayStart: routeMocks.utcDayStart,
  cleanDailyCap: routeMocks.cleanDailyCap,
}));

const { POST: bulkModels } = await import("../../src/app/api/models/custom/bulk/route.js");
const { DELETE: bulkDeleteKeys } = await import("../../src/app/api/keys/bulk/route.js");
const dailyCapsRoute = await import("../../src/app/api/keys/daily-caps/route.js");

const postModels = (payload) => bulkModels(new Request("http://localhost/api/models/custom/bulk", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
}));

describe("POST /api/models/custom/bulk", () => {
  it("updates many models, reports per-item failures, never aborts", async () => {
    const res = await postModels({
      action: "update",
      items: [
        { providerAlias: "dahl", id: "m1", name: "Renamed" },
        { providerAlias: "", id: "m2" },
        { providerAlias: "dahl", id: "m3", capsOverride: { vision: true } },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.updated).toEqual(["dahl/m1", "dahl/m3"]);
    expect(res.body.failed).toHaveLength(1);
    expect(routeMocks.addCustomModel).toHaveBeenCalledTimes(2);
  });

  it("deletes many models", async () => {
    const res = await postModels({ action: "delete", items: [{ providerAlias: "dahl", id: "m1" }, { providerAlias: "dahl", id: "m2", type: "stt" }] });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toEqual(["dahl/m1", "dahl/m2"]);
  });

  it("rejects a bad action, empty items, and batches over 50", async () => {
    expect((await postModels({ action: "explode", items: [{ providerAlias: "d", id: "m" }] })).status).toBe(400);
    expect((await postModels({ action: "delete", items: [] })).status).toBe(400);
    const big = Array.from({ length: 51 }, (_, i) => ({ providerAlias: "d", id: `m${i}` }));
    expect((await postModels({ action: "delete", items: big })).status).toBe(400);
  });
});

describe("DELETE /api/keys/bulk", () => {
  it("deletes many keys, reports unknown ids as failures", async () => {
    const res = await bulkDeleteKeys(new Request("http://localhost/api/keys/bulk", {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: ["k1", "missing", "k2"] }),
    }));
    expect(res.status).toBe(200);
    expect(res.body.deleted).toEqual(["k1", "k2"]);
    expect(res.body.failed).toEqual([{ id: "missing", error: "Key not found" }]);
  });

  it("rejects empty ids and batches over 50", async () => {
    const del = (ids) => bulkDeleteKeys(new Request("http://localhost/api/keys/bulk", {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }),
    }));
    expect((await del([])).status).toBe(400);
    expect((await del(Array.from({ length: 51 }, (_, i) => `k${i}`))).status).toBe(400);
  });
});

describe("GET/POST /api/keys/daily-caps", () => {
  it("lists each key's cap with today's spend and remaining", async () => {
    const res = await dailyCapsRoute.GET();
    expect(res.status).toBe(200);
    expect(res.body.day).toBe("2026-12-02");
    expect(res.body.caps).toEqual([
      { id: "k1", name: "seller", dailyCapUsd: 5, spentTodayUsd: 1.25, remainingUsd: 3.75 },
      { id: "k2", name: "free", dailyCapUsd: null, spentTodayUsd: 0, remainingUsd: null },
    ]);
  });

  it("sets a cap, rejects garbage, and 404s an unknown key", async () => {
    const post = (payload) => dailyCapsRoute.POST(new Request("http://localhost/api/keys/daily-caps", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    }));
    const ok = await post({ keyId: "k1", dailyCapUsd: 10 });
    expect(ok.status).toBe(200);
    expect(ok.body.dailyCapUsd).toBe(10);
    expect((await post({ keyId: "k1", dailyCapUsd: -3 })).status).toBe(400);
    expect((await post({ keyId: "nope", dailyCapUsd: 10 })).status).toBe(404);
  });
});
