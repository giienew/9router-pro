// Providers backend perf queue: stats SQL projection + cooldown count,
// reorder column-only scan, test-batch identity refs, provider-scoped
// lite card fields. Repo tests run against a real in-memory SQLite
// (node:sqlite) behind a mocked driver, so the json_extract/json_each
// SQL itself is exercised, not just the JS aggregation.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../src/lib/db/driver.js", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE providerConnections (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, authType TEXT NOT NULL,
    name TEXT, email TEXT, priority INTEGER, isActive INTEGER DEFAULT 1,
    data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`);
  const adapter = {
    driver: "node:sqlite-test",
    run(sql, params = []) {
      if (/^UPDATE providerConnections SET priority/.test(sql)) globalThis.__pcPriorityUpdates++;
      const r = db.prepare(sql).run(...params);
      return { changes: Number(r.changes ?? 0), lastInsertRowid: Number(r.lastInsertRowid ?? 0) };
    },
    get(sql, params = []) { return db.prepare(sql).get(...params); },
    all(sql, params = []) { return db.prepare(sql).all(...params); },
    exec(sql) { return db.exec(sql); },
    transaction(fn) {
      db.exec("SAVEPOINT pc_test");
      try { const r = fn(); db.exec("RELEASE pc_test"); return r; }
      catch (e) { db.exec("ROLLBACK TO pc_test"); db.exec("RELEASE pc_test"); throw e; }
    },
  };
  globalThis.__pcAdapter = adapter;
  globalThis.__pcPriorityUpdates = 0;
  return { getAdapter: async () => adapter, getAdapterSync: () => adapter };
});

vi.mock("@/models", () => ({
  getProviderConnections: vi.fn(async () => []),
  getProviderConnectionsPage: vi.fn(async () => ({ connections: [], total: 0, page: 1, pageSize: 100 })),
  getProviderConnectionStats: vi.fn(async () => ({})),
  getActiveConnectionRefs: vi.fn(async () => []),
  bulkSetConnectionsActive: vi.fn(async () => 0),
  createProviderConnection: vi.fn(async () => ({})),
  getApikeyConnectionNames: vi.fn(async () => []),
  getProviderNodeById: vi.fn(async () => null),
  getProviderNodes: vi.fn(async () => []),
  getProxyPoolById: vi.fn(async () => null),
}));
vi.mock("../../src/app/api/providers/[id]/test/testUtils.js", () => ({
  testSingleConnection: vi.fn(async () => ({ valid: true, latencyMs: 1 })),
}));
vi.mock("@/lib/batchTestRegistry", () => ({
  registerBatchJob: vi.fn(), isBatchStopped: vi.fn(() => false), clearBatchJob: vi.fn(),
}));
vi.mock("@/lib/providerStatsCache", () => ({
  getStatsCache: vi.fn(() => ({ data: null, at: 0 })),
  setStatsCache: vi.fn(), invalidateStatsCache: vi.fn(), STATS_TTL_MS: 5000,
}));
vi.mock("@/lib/auth/dashboardThrottle", () => ({
  checkDashboardThrottle: vi.fn(() => ({ allowed: true })),
  dashboardThrottleResponse: vi.fn(),
  DASHBOARD_THROTTLE_MAX_TEST: 10,
}));
vi.mock("@/sse/services/providerBreaker.js", () => ({
  getProviderBreakerSnapshot: vi.fn(() => ({})),
}));

import {
  getProviderConnectionStats,
  getActiveConnectionRefs,
  reorderProviderConnections,
  deleteProviderConnection,
} from "../../src/lib/db/repos/connectionsRepo.js";
import { POST as testBatchPost } from "@/app/api/providers/test-batch/route.js";
import { GET as providersGet } from "@/app/api/providers/route.js";
import {
  getProviderConnections, getProviderConnectionsPage, getActiveConnectionRefs as refsMock,
} from "@/models";
import { testSingleConnection } from "../../src/app/api/providers/[id]/test/testUtils.js";

const db = () => globalThis.__pcAdapter;
const future = () => new Date(Date.now() + 60_000).toISOString();
const past = () => new Date(Date.now() - 60_000).toISOString();

function seed({ id, provider = "dahl", authType = "apikey", name = id, email = null,
  priority = 1, isActive = 1, data = {}, createdAt = "2026-01-01T00:00:00.000Z",
  updatedAt = "2026-01-01T00:00:00.000Z" }) {
  db().run(
    `INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, provider, authType, name, email, priority, isActive,
     typeof data === "string" ? data : JSON.stringify(data), createdAt, updatedAt],
  );
}

beforeEach(() => {
  db().run(`DELETE FROM providerConnections`);
  globalThis.__pcPriorityUpdates = 0;
  vi.clearAllMocks();
});

describe("getProviderConnectionStats (SQL projection + cooldown)", () => {
  it("counts connected/error/cooldown with the page's rules", async () => {
    seed({ id: "a", data: { testStatus: "active", modelLock_m1: future(), lastTested: "2026-01-02T00:00:00.000Z" } });
    seed({ id: "b", data: { testStatus: "unavailable", modelLock___all: future(), lastError: "429", errorCode: 429, lastErrorAt: "2026-01-03T00:00:00.000Z" } });
    seed({ id: "c", data: { testStatus: "unavailable", modelLock_m1: past() } });
    seed({ id: "d", data: { testStatus: "error", lastError: "old", lastErrorAt: "2026-01-01T00:00:00.000Z" } });
    seed({ id: "e", isActive: 0, data: { testStatus: "error", modelLock_m1: future() } });
    seed({ id: "f", data: { testStatus: "success", lastTested: "2026-01-04T00:00:00.000Z" } });

    const s = (await getProviderConnectionStats())["dahl|apikey"];
    expect(s.total).toBe(6);
    expect(s.connected).toBe(3); // a, c (lock expired), f
    expect(s.error).toBe(2); // b, d — inactive e excluded
    expect(s.cooldown).toBe(2); // a + b; inactive e excluded
    expect(s.allDisabled).toBe(false);
    expect(s.latestError).toMatchObject({ lastError: "429", errorCode: 429 });
    expect(s.lastTested).toBe("2026-01-04T00:00:00.000Z");
  });

  it("all-disabled provider: total only, cooldown 0", async () => {
    seed({ id: "a", provider: "mlai", authType: "oauth", isActive: 0, data: { testStatus: "unavailable", modelLock___all: future() } });
    const s = (await getProviderConnectionStats())["mlai|oauth"];
    expect(s).toMatchObject({ total: 1, connected: 0, error: 0, cooldown: 0, allDisabled: true });
  });

  it("numeric epoch lock cools down; garbage lock does not", async () => {
    seed({ id: "a", data: { testStatus: "unavailable", modelLock___all: Date.now() + 60_000 } });
    seed({ id: "b", data: { testStatus: "unavailable", modelLock_m1: "garbage" } });
    const s = (await getProviderConnectionStats())["dahl|apikey"];
    expect(s).toMatchObject({ connected: 1, error: 1, cooldown: 1 });
  });

  it("malformed data blob falls back instead of throwing", async () => {
    seed({ id: "a", data: { testStatus: "active", modelLock_m1: future() } });
    seed({ id: "bad", provider: "broken", data: "not json{" });
    const stats = await getProviderConnectionStats();
    expect(stats["dahl|apikey"]).toMatchObject({ total: 1, connected: 1, cooldown: 1 });
    expect(stats["broken|apikey"]).toMatchObject({ total: 1, connected: 0, error: 0, cooldown: 0 });
  });
});

describe("reorderProviderConnections (column-only)", () => {
  const priorities = (provider) => Object.fromEntries(
    db().all(`SELECT id, priority FROM providerConnections WHERE provider = ?`, [provider])
      .map((r) => [r.id, r.priority]),
  );

  it("normalizes gaps without parsing data blobs", async () => {
    seed({ id: "a", provider: "p1", priority: 2, data: "not json{" });
    seed({ id: "b", provider: "p1", priority: 5, data: "not json{" });
    await reorderProviderConnections("p1");
    expect(priorities("p1")).toEqual({ a: 1, b: 2 });
  });

  it("duplicate priorities: newer updatedAt wins the earlier slot", async () => {
    seed({ id: "a", provider: "p1", priority: 1, updatedAt: "2026-01-01T00:00:00.000Z" });
    seed({ id: "b", provider: "p1", priority: 1, updatedAt: "2026-01-02T00:00:00.000Z" });
    await reorderProviderConnections("p1");
    expect(priorities("p1")).toEqual({ b: 1, a: 2 });
  });

  it("already 1..N: fast path, zero writes", async () => {
    seed({ id: "a", provider: "p1", priority: 1 });
    seed({ id: "b", provider: "p1", priority: 2 });
    seed({ id: "c", provider: "p1", priority: 3 });
    await reorderProviderConnections("p1");
    expect(globalThis.__pcPriorityUpdates).toBe(0);
    expect(priorities("p1")).toEqual({ a: 1, b: 2, c: 3 });
  });

  it("fractional priorities are normalized, not fast-pathed", async () => {
    seed({ id: "a", provider: "p1", priority: 1 });
    seed({ id: "b", provider: "p1", priority: 2.5 });
    seed({ id: "c", provider: "p1", priority: 3 });
    await reorderProviderConnections("p1");
    expect(priorities("p1")).toEqual({ a: 1, b: 2, c: 3 });
  });

  it("delete re-normalizes the remaining rows", async () => {
    seed({ id: "a", provider: "p1", priority: 1 });
    seed({ id: "b", provider: "p1", priority: 2 });
    seed({ id: "c", provider: "p1", priority: 3 });
    await deleteProviderConnection("a");
    expect(priorities("p1")).toEqual({ b: 1, c: 2 });
  });
});

describe("getActiveConnectionRefs", () => {
  it("active only, provider-scoped in SQL, no data blob, null/0 priority last", async () => {
    seed({ id: "a", provider: "dahl", priority: 2, data: { apiKey: "secret" } });
    seed({ id: "b", provider: "dahl", priority: 1 });
    seed({ id: "c", provider: "dahl", priority: null });
    seed({ id: "d", provider: "dahl", priority: 0, createdAt: "2025-12-31T00:00:00.000Z" });
    seed({ id: "e", provider: "dahl", priority: 3, isActive: 0 });
    seed({ id: "f", provider: "other", priority: 1 });

    const refs = await getActiveConnectionRefs("dahl");
    expect(refs.map((r) => r.id)).toEqual(["b", "a", "d", "c"]);
    expect(Object.keys(refs[0]).sort()).toEqual(["authType", "email", "id", "name", "provider"]);

    const all = await getActiveConnectionRefs();
    expect(all.map((r) => r.id)).toContain("f");
    expect(all.map((r) => r.id)).not.toContain("e");
  });
});

describe("POST /api/providers/test-batch (refs, validate-first)", () => {
  const post = (body) => testBatchPost({ json: async () => body, signal: undefined });

  it("invalid mode 400s without loading connections", async () => {
    const res = await post({ mode: "nope" });
    expect(res.status).toBe(400);
    expect(refsMock).not.toHaveBeenCalled();
  });

  it("provider mode without providerId 400s without loading", async () => {
    const res = await post({ mode: "provider" });
    expect(res.status).toBe(400);
    expect(refsMock).not.toHaveBeenCalled();
  });

  it("provider mode scopes refs in SQL and tests each", async () => {
    vi.mocked(refsMock).mockResolvedValue([
      { id: "a", provider: "dahl", authType: "apikey", name: "A", email: null },
      { id: "b", provider: "dahl", authType: "apikey", name: "B", email: null },
    ]);
    vi.mocked(testSingleConnection)
      .mockResolvedValueOnce({ valid: true, latencyMs: 5 })
      .mockResolvedValueOnce({ valid: false, latencyMs: 7, error: "401", statusCode: 401 });
    const body = await (await post({ mode: "provider", providerId: "dahl" })).json();
    expect(refsMock).toHaveBeenCalledWith("dahl");
    expect(body.summary).toMatchObject({ total: 2, planned: 2, passed: 1, failed: 1 });
    expect(body.failuresOnly).toBe(true);
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({ connectionId: "b", connectionName: "B", error: "401" });
  });

  it("group modes filter refs by auth group", async () => {
    vi.mocked(refsMock).mockResolvedValue([
      { id: "a", provider: "dahl", authType: "apikey", name: "A", email: null },
      { id: "b", provider: "codex", authType: "oauth", name: "B", email: null },
      { id: "c", provider: "some", authType: "cookie", name: "C", email: null },
    ]);
    const body = await (await post({ mode: "apikey" })).json();
    expect(refsMock).toHaveBeenCalledWith(undefined);
    expect(testSingleConnection).toHaveBeenCalledTimes(1);
    expect(testSingleConnection).toHaveBeenCalledWith("a");
    expect(body.summary).toMatchObject({ total: 1, planned: 1, passed: 1, failed: 0 });
  });
});

describe("GET /api/providers lite card fields", () => {
  const conn = () => ({
    id: "a", provider: "dahl", authType: "apikey", name: "A", email: null,
    displayName: "A disp", isActive: true, priority: 1, testStatus: "unavailable",
    lastError: "429 slow down", apiKey: "secret",
    modelLock_m1: future(), modelLock_m2: past(),
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    providerSpecificData: {
      proxyPoolId: "pool1", connectionProxyEnabled: true,
      connectionProxyUrl: "http://user:pass@proxy:8080", connectionNoProxy: "localhost",
      sessionToken: "secret2",
    },
  });
  const get = (qs) => providersGet({ url: `http://x/api/providers?${qs}` });

  it("provider-scoped lite carries card fields, no secrets, no raw locks", async () => {
    vi.mocked(getProviderConnections).mockResolvedValue([conn()]);
    const body = await (await get("provider=dahl&lite=1")).json();
    const c = body.connections[0];
    expect(c.displayName).toBe("A disp");
    expect(c.lastError).toBe("429 slow down");
    expect(new Date(c.modelLockUntil).getTime()).toBeGreaterThan(Date.now());
    expect(c.providerSpecificData.proxyPoolId).toBe("pool1");
    expect(c.providerSpecificData.connectionProxyEnabled).toBe(true);
    expect(c.providerSpecificData.connectionProxyUrl).not.toContain("pass");
    expect(c.apiKey).toBeUndefined();
    expect(c.modelLock_m1).toBeUndefined();
    expect(c.providerSpecificData.sessionToken).toBeUndefined();
  });

  it("global lite stays picker-slim (no card fields)", async () => {
    vi.mocked(getProviderConnections).mockResolvedValue([conn()]);
    const body = await (await get("lite=1")).json();
    const c = body.connections[0];
    expect(c.lastError).toBeUndefined();
    expect(c.modelLockUntil).toBeUndefined();
    expect(c.displayName).toBeUndefined();
    expect(c.providerSpecificData.connectionProxyUrl).toBeUndefined();
  });

  it("paged provider lite keeps pagination contract + card fields", async () => {
    vi.mocked(getProviderConnectionsPage).mockResolvedValue({
      connections: [conn()], total: 12345, page: 1, pageSize: 100,
    });
    const body = await (await get("provider=dahl&page=1&pageSize=100&lite=1")).json();
    expect(body).toMatchObject({ total: 12345, page: 1, pageSize: 100 });
    expect(body.connections[0].lastError).toBe("429 slow down");
    expect(getProviderConnectionsPage).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "dahl", page: 1, pageSize: 100 }),
    );
  });
});
