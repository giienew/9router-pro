import { describe, it, expect, vi, beforeEach } from "vitest";

// Settings audit regressions: wrong-typed patches, plaintext password fields
// persisting/echoing, and empty backup selections widening to "everything".

const mocks = vi.hoisted(() => ({
  store: { data: {} },
  exportDb: vi.fn(async () => ({ format: "9router-backup" })),
  importDb: vi.fn(async () => {}),
  readSnapshot: vi.fn(() => ({ meta: { id: "snap1" }, payload: { format: "9router-backup" } })),
}));

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body, init) => ({ status: init?.status || 200, body, headers: init?.headers || {} }),
  },
}));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ set: vi.fn(), get: vi.fn() })) }));
vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({ ...mocks.store.data })),
  updateSettings: vi.fn(async (updates) => {
    mocks.store.data = { ...mocks.store.data, ...updates };
    return { ...mocks.store.data };
  }),
  exportDb: mocks.exportDb,
  importDb: mocks.importDb,
}));
vi.mock("@/lib/auth/dashboardSession", () => ({
  ensurePasswordReady: vi.fn(async () => ({ ...mocks.store.data })),
  getTokenVersion: vi.fn(() => 0),
  setDashboardAuthCookie: vi.fn(async () => {}),
  verifyStoredPassword: vi.fn(async () => true),
  verifyDashboardPassword: vi.fn(async (pw) => pw === "correct-password"),
}));
vi.mock("@/lib/network/outboundProxy", () => ({ applyOutboundProxyEnv: vi.fn() }));
vi.mock("open-sse/services/combo.js", () => ({ resetComboRotation: vi.fn() }));
vi.mock("@/lib/db/paths.js", () => ({ DATA_FILE: "/tmp/test-data.sqlite" }));
vi.mock("@/lib/apiError.js", () => ({
  apiErrorResponse: (error, { message }) => ({ status: 500, body: { error: message } }),
}));
vi.mock("@/lib/auth/ssoTestGate.js", () => ({
  checkSsoOnlyGate: vi.fn(() => null),
  SSO_ONLY_MODES: ["sso", "oidc", "saml"],
}));
vi.mock("@/lib/backup/autoBackup.js", () => ({
  createSnapshot: vi.fn(async () => ({ id: "snap1" })),
  listSnapshots: vi.fn(() => []),
  readSnapshot: mocks.readSnapshot,
}));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: vi.fn(async () => "cli-token-value"),
}));
vi.mock("@/lib/notify.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getNotifyConfig: vi.fn(async () => actual.defaultNotifyConfig()),
    saveNotifyConfig: vi.fn(async (cfg) => cfg),
    getNotifyStatus: vi.fn(async () => ({})),
  };
});
vi.mock("@/lib/network/proxyTest", () => ({
  testProxyUrl: vi.fn(async ({ proxyUrl }) =>
    proxyUrl === "bad"
      ? { ok: false, status: 400, error: "Invalid proxy URL: http://user:pass@host" }
      : { ok: false, status: 403, statusText: "Forbidden" }
  ),
}));

const settingsRoute = await import("../../src/app/api/settings/route.js");
const databaseRoute = await import("../../src/app/api/settings/database/route.js");
const snapshotRoute = await import("../../src/app/api/settings/backup/[id]/route.js");
const webhookEventsRoute = await import("../../src/app/api/settings/webhook-events/route.js");
const notificationsRoute = await import("../../src/app/api/settings/notifications/route.js");
const proxyTestRoute = await import("../../src/app/api/settings/proxy-test/route.js");
const { normalizeNotifyConfig } = await import("../../src/lib/notify.js");

const patch = (body) =>
  settingsRoute.PATCH({ json: async () => body, headers: { get: () => null } });

beforeEach(() => {
  mocks.store.data = {};
  vi.clearAllMocks();
  mocks.exportDb.mockResolvedValue({ format: "9router-backup" });
  mocks.importDb.mockResolvedValue(undefined);
  mocks.readSnapshot.mockReturnValue({ meta: { id: "snap1" }, payload: { format: "9router-backup" } });
  delete process.env.INITIAL_PASSWORD;
});

describe("PATCH /api/settings validation", () => {
  it("rejects non-object bodies instead of storing indexed keys", async () => {
    for (const body of [null, [1, 2], "requireLogin=false", 42]) {
      const res = await patch(body);
      expect(res.status).toBe(400);
    }
    expect(mocks.store.data).toEqual({});
  });

  it("rejects wrong-typed known settings", async () => {
    const cases = [
      { requireLogin: "false" },
      { requireApiKey: 0 },
      { outboundProxyUrl: { url: "x" } },
      { stickyRoundRobinLimit: "3" },
      { stickyRoundRobinLimit: 0 },
      { autoBackupKeep: 999 },
      { fallbackStrategy: "yolo" },
      { comboStrategy: "yolo" },
      { authMode: "yolo" },
      { providerStrategies: [] },
      { dbMaintenance: { retentionDays: null } },
      { dbMaintenance: { retentionDays: 0 } },
      { responseCache: { ttlSeconds: null } },
      { responseCache: { semantic: { threshold: 2 } } },
      { oidcClientSecret: 12345 },
    ];
    for (const body of cases) {
      const res = await patch(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(mocks.store.data).toEqual({});
  });

  it("accepts well-typed patches from every dashboard page shape", async () => {
    const res = await patch({
      requireLogin: true,
      fallbackStrategy: "balanced",
      comboStrategy: "auto",
      stickyRoundRobinLimit: 3,
      autoBackupKeep: 7,
      dbMaintenance: { enabled: true, retentionDays: 90 },
      responseCache: { enabled: false, ttlSeconds: 3600, maxEntries: 1000 },
      providerStrategies: {},
      ccFilterNaming: true,
    });
    expect(res.status).toBe(200);
    expect(mocks.store.data.requireLogin).toBe(true);
  });

  it("never stores or echoes a lone currentPassword", async () => {
    const res = await patch({ currentPassword: "hunter2-secret", rtkEnabled: true });
    expect(res.status).toBe(200);
    expect(mocks.store.data.currentPassword).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain("hunter2-secret");
  });

  it("rejects an empty newPassword instead of a silent no-op save", async () => {
    const res = await patch({ currentPassword: "x", newPassword: "" });
    expect(res.status).toBe(400);
  });

  it("GET strips legacy-stored plaintext password fields", async () => {
    mocks.store.data = { currentPassword: "hunter2-secret", newPassword: "hunter3-secret", rtkEnabled: true };
    const res = await settingsRoute.GET();
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("hunter2-secret");
    expect(JSON.stringify(res.body)).not.toContain("hunter3-secret");
  });
});

describe("backup selection guards", () => {
  const exportReq = (qs) => ({
    nextUrl: { searchParams: new URLSearchParams(qs) },
    headers: { get: (h) => (h === "x-9r-password" ? "correct-password" : null) },
  });

  it("empty/invalid sections or providers do not widen to a full export", async () => {
    for (const qs of ["sections=", "sections=typo", "providers=", "sections=combos&providers="]) {
      const res = await databaseRoute.GET(exportReq(qs));
      expect(res.status, qs).toBe(400);
    }
    expect(mocks.exportDb).not.toHaveBeenCalled();
  });

  it("valid selective export works and is no-store", async () => {
    const res = await databaseRoute.GET(exportReq("sections=combos&providers=dahl"));
    expect(res.status).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(mocks.exportDb).toHaveBeenCalledWith({ sections: ["combos"], providers: ["dahl"] });
  });

  it("applySections=[] does not widen to a full import", async () => {
    const res = await databaseRoute.POST({
      json: async () => ({ format: "9router-backup", password: "correct-password", applySections: [] }),
      headers: { get: () => null },
    });
    expect(res.status).toBe(400);
    expect(mocks.importDb).not.toHaveBeenCalled();
  });

  it("applySections=[] does not widen to a full snapshot restore", async () => {
    const res = await snapshotRoute.POST(
      { json: async () => ({ password: "correct-password", applySections: [] }) },
      { params: Promise.resolve({ id: "snap1" }) }
    );
    expect(res.status).toBe(400);
    expect(mocks.importDb).not.toHaveBeenCalled();
  });

  it("snapshot download is no-store", async () => {
    const res = await snapshotRoute.GET(
      { headers: { get: () => "correct-password" } },
      { params: Promise.resolve({ id: "snap1" }) }
    );
    expect(res.status).toBe(200);
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });

  it("non-object import body is a 400, not a 500", async () => {
    const res = await databaseRoute.POST({
      json: async () => null,
      headers: { get: () => null },
    });
    expect(res.status).toBe(400);
  });
});

describe("notifications / webhook-events / proxy-test", () => {
  it("webhook-events events:null is a 400, not a 500", async () => {
    const res = await webhookEventsRoute.POST({ json: async () => ({ events: null }) });
    expect(res.status).toBe(400);
  });

  it("notifications malformed JSON is a 400, not a 500", async () => {
    const res = await notificationsRoute.POST({
      json: async () => { throw new Error("Unexpected token"); },
    });
    expect(res.status).toBe(400);
  });

  it("numeric Telegram chatId is kept, not dropped", () => {
    const cfg = normalizeNotifyConfig({ telegram: { enabled: true, botToken: "t", chatId: 123456 } });
    expect(cfg.telegram.chatId).toBe("123456");
  });

  it("proxy-test rejects non-http testUrl and never echoes proxy credentials", async () => {
    const badScheme = await proxyTestRoute.POST({
      json: async () => ({ proxyUrl: "http://127.0.0.1:7897", testUrl: "file:///etc/passwd" }),
    });
    expect(badScheme.status).toBe(400);

    const badProxy = await proxyTestRoute.POST({ json: async () => ({ proxyUrl: "bad" }) });
    expect(badProxy.status).toBe(400);
    expect(JSON.stringify(badProxy.body)).not.toContain("user:pass");

    const upstream = await proxyTestRoute.POST({ json: async () => ({ proxyUrl: "http://127.0.0.1:7897" }) });
    expect(upstream.status).toBe(403);
    expect(upstream.body.error).toContain("403");
    expect(upstream.body.error).toContain("Forbidden");
  });
});
