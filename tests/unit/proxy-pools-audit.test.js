// Proxy Pools audit fixes: credential masking in API responses, masked
// password round-trip on edit, health-job robustness (throwing probe /
// concurrent start must not wedge `running`), and the bulk endpoints that
// replace one-request-per-pool dashboard actions.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getProxyPools: vi.fn(),
  getProxyPoolById: vi.fn(),
  createProxyPool: vi.fn(),
  updateProxyPool: vi.fn(),
  getProviderConnections: vi.fn(),
  repoGetProxyPools: vi.fn(),
  repoUpdateProxyPool: vi.fn(),
  bulkCreateProxyPools: vi.fn(),
  bulkSetProxyPoolsActive: vi.fn(),
  deleteProxyPoolsByIds: vi.fn(),
  getBoundProxyPoolIds: vi.fn(),
  testProxyUrl: vi.fn(),
  testRelayUrl: vi.fn(),
}));

vi.mock("@/models", async () => {
  const actual = await vi.importActual("../../src/lib/db/repos/proxyPoolsRepo.js");
  return {
    createProxyPool: mocks.createProxyPool,
    getProviderConnections: mocks.getProviderConnections,
    getProxyPools: mocks.getProxyPools,
    getProxyPoolById: mocks.getProxyPoolById,
    updateProxyPool: mocks.updateProxyPool,
    validateProxyUrl: actual.validateProxyUrl,
    toPublicProxyPool: actual.toPublicProxyPool,
  };
});

vi.mock("@/lib/db/repos/proxyPoolsRepo", async () => {
  const actual = await vi.importActual("../../src/lib/db/repos/proxyPoolsRepo.js");
  return {
    ...actual,
    getProxyPools: mocks.repoGetProxyPools,
    updateProxyPool: mocks.repoUpdateProxyPool,
    bulkCreateProxyPools: mocks.bulkCreateProxyPools,
    bulkSetProxyPoolsActive: mocks.bulkSetProxyPoolsActive,
    deleteProxyPoolsByIds: mocks.deleteProxyPoolsByIds,
  };
});

vi.mock("@/lib/db/repos/connectionsRepo", () => ({
  getBoundProxyPoolIds: mocks.getBoundProxyPoolIds,
}));

vi.mock("@/lib/network/proxyTest", () => ({
  testProxyUrl: mocks.testProxyUrl,
  testRelayUrl: mocks.testRelayUrl,
}));

import {
  maskProxyUrlPassword,
  hasMaskedProxyPassword,
  sanitizeProxyErrorText,
  toPublicProxyPool,
} from "../../src/lib/db/repos/proxyPoolsRepo.js";
import { GET as listPools, POST as createPool } from "../../src/app/api/proxy-pools/route.js";
import { PUT as updatePool } from "../../src/app/api/proxy-pools/[id]/route.js";
import { POST as bulkAction } from "../../src/app/api/proxy-pools/bulk/route.js";
import { POST as bulkImport } from "../../src/app/api/proxy-pools/bulk-import/route.js";
import { startProxyHealthJob, getProxyHealthJobState } from "../../src/lib/network/proxyHealthJob.js";
import { __resetDashboardThrottle } from "../../src/lib/auth/dashboardThrottle.js";

const SECRET_POOL = {
  id: "pool-1",
  name: "secret pool",
  proxyUrl: "http://user:s3cr3t-value@proxy.example.com:8080",
  noProxy: "",
  type: "http",
  isActive: true,
  testStatus: "error",
  lastError: "connect failed via http://user:s3cr3t-value@proxy.example.com:8080",
};

function jsonRequest(url, body, method = "POST") {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetDashboardThrottle();
});

describe("proxy credential masking helpers", () => {
  it("masks only the password, scheme and bare forms", () => {
    expect(maskProxyUrlPassword("http://user:s3cr3t-value@proxy.example.com:8080"))
      .toBe("http://user:***@proxy.example.com:8080");
    expect(maskProxyUrlPassword("user:s3cr3t-value@proxy.example.com:8080"))
      .toBe("user:***@proxy.example.com:8080");
    expect(maskProxyUrlPassword("http://proxy.example.com:8080"))
      .toBe("http://proxy.example.com:8080");
    expect(maskProxyUrlPassword("http://user@proxy.example.com:8080"))
      .toBe("http://user@proxy.example.com:8080");
  });

  it("detects a masked password and sanitizes error text", () => {
    expect(hasMaskedProxyPassword("http://user:***@proxy.example.com:8080")).toBe(true);
    expect(hasMaskedProxyPassword("http://user:real@proxy.example.com:8080")).toBe(false);
    const cleaned = sanitizeProxyErrorText(SECRET_POOL.lastError, SECRET_POOL.proxyUrl);
    expect(cleaned).not.toContain("s3cr3t-value");
    expect(cleaned).toContain("***@proxy.example.com");
  });

  it("toPublicProxyPool never carries the password", () => {
    const pub = toPublicProxyPool(SECRET_POOL);
    expect(JSON.stringify(pub)).not.toContain("s3cr3t-value");
    expect(pub.proxyUrl).toBe("http://user:***@proxy.example.com:8080");
  });
});

describe("GET/POST /api/proxy-pools masking", () => {
  it("list response masks proxyUrl and lastError", async () => {
    mocks.getProxyPools.mockResolvedValue([SECRET_POOL]);
    const res = await listPools(new Request("http://localhost/api/proxy-pools"));
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("s3cr3t-value");
    expect(body.proxyPools[0].proxyUrl).toContain(":***@");
  });

  it("create response masks, and creating with a masked password is rejected", async () => {
    mocks.createProxyPool.mockResolvedValue(SECRET_POOL);
    const ok = await createPool(jsonRequest("http://localhost/api/proxy-pools", {
      name: "x", proxyUrl: SECRET_POOL.proxyUrl,
    }));
    expect(ok.status).toBe(201);
    expect(JSON.stringify(await ok.json())).not.toContain("s3cr3t-value");

    const masked = await createPool(jsonRequest("http://localhost/api/proxy-pools", {
      name: "x", proxyUrl: "http://user:***@proxy.example.com:8080",
    }));
    expect(masked.status).toBe(400);
    expect(mocks.createProxyPool).toHaveBeenCalledTimes(1);
  });

  it("invalid JSON is a 400, not a 500", async () => {
    const res = await createPool(new Request("http://localhost/api/proxy-pools", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{nope",
    }));
    expect(res.status).toBe(400);
  });
});

describe("PUT /api/proxy-pools/[id] masked round-trip", () => {
  it("unchanged masked URL keeps the stored credential", async () => {
    mocks.getProxyPoolById.mockResolvedValue(SECRET_POOL);
    mocks.updateProxyPool.mockImplementation(async (id, updates) => ({ ...SECRET_POOL, ...updates }));
    const res = await updatePool(
      jsonRequest("http://localhost/api/proxy-pools/pool-1", {
        name: "renamed", proxyUrl: "http://user:***@proxy.example.com:8080",
      }, "PUT"),
      { params: Promise.resolve({ id: "pool-1" }) },
    );
    expect(res.status).toBe(200);
    const [, updates] = mocks.updateProxyPool.mock.calls[0];
    expect(updates).not.toHaveProperty("proxyUrl");
    expect(JSON.stringify(await res.json())).not.toContain("s3cr3t-value");
  });

  it("masked password on a changed URL is rejected instead of stored", async () => {
    mocks.getProxyPoolById.mockResolvedValue(SECRET_POOL);
    const res = await updatePool(
      jsonRequest("http://localhost/api/proxy-pools/pool-1", {
        proxyUrl: "http://user:***@other.example.com:9090",
      }, "PUT"),
      { params: Promise.resolve({ id: "pool-1" }) },
    );
    expect(res.status).toBe(400);
    expect(mocks.updateProxyPool).not.toHaveBeenCalled();
  });
});

describe("bulk endpoints", () => {
  it("bulk delete skips bound pools", async () => {
    mocks.getBoundProxyPoolIds.mockResolvedValue(["pool-2"]);
    mocks.deleteProxyPoolsByIds.mockResolvedValue(1);
    const res = await bulkAction(jsonRequest("http://localhost/api/proxy-pools/bulk", {
      ids: ["pool-1", "pool-2", "pool-1"], delete: true,
    }));
    expect(await res.json()).toEqual({ deleted: 1, skippedBound: 1 });
    expect(mocks.deleteProxyPoolsByIds).toHaveBeenCalledWith(["pool-1"]);
  });

  it("bulk set-active is one call; empty ids and bad shape are 400", async () => {
    mocks.bulkSetProxyPoolsActive.mockResolvedValue(2);
    const res = await bulkAction(jsonRequest("http://localhost/api/proxy-pools/bulk", {
      ids: ["a", "b"], isActive: false,
    }));
    expect(await res.json()).toEqual({ changed: 2, isActive: false });
    const bad = await bulkAction(jsonRequest("http://localhost/api/proxy-pools/bulk", { ids: [] }));
    expect(bad.status).toBe(400);
  });

  it("bulk-import caps entries and returns counts", async () => {
    mocks.bulkCreateProxyPools.mockResolvedValue({ created: 1, skipped: 1, failed: 0, errors: [] });
    const res = await bulkImport(jsonRequest("http://localhost/api/proxy-pools/bulk-import", {
      entries: [{ name: "a", proxyUrl: "http://127.0.0.1:8080" }],
    }));
    expect(res.status).toBe(201);
    expect((await res.json()).created).toBe(1);
    const tooMany = await bulkImport(jsonRequest("http://localhost/api/proxy-pools/bulk-import", {
      entries: Array.from({ length: 5001 }, () => ({ name: "a", proxyUrl: "http://127.0.0.1:8080" })),
    }));
    expect(tooMany.status).toBe(400);
  });
});

describe("proxy health job robustness", () => {
  it("a throwing probe counts as failed and the job finishes (not stuck running)", async () => {
    mocks.repoGetProxyPools.mockResolvedValue([
      { id: "p1", type: "http", isActive: true, proxyUrl: "http://127.0.0.1:8080" },
      { id: "p2", type: "http", isActive: true, proxyUrl: "http://127.0.0.1:8081" },
    ]);
    mocks.testProxyUrl
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ ok: true, status: 200 });
    mocks.repoUpdateProxyPool.mockResolvedValue({});
    await startProxyHealthJob();
    await vi.waitFor(() => expect(getProxyHealthJobState().running).toBe(false));
    const state = getProxyHealthJobState();
    expect(state).toMatchObject({ total: 2, done: 2, passed: 1, failed: 1 });
    expect(state.finishedAt).toBeTruthy();
  });

  it("concurrent starts run one job only", async () => {
    let release;
    mocks.repoGetProxyPools.mockImplementation(
      () => new Promise((resolve) => { release = () => resolve([]); }),
    );
    const first = startProxyHealthJob();
    const second = await startProxyHealthJob();
    expect(second.running).toBe(true);
    release();
    await first;
    await vi.waitFor(() => expect(getProxyHealthJobState().running).toBe(false));
    expect(mocks.repoGetProxyPools).toHaveBeenCalledTimes(1);
  });
});
