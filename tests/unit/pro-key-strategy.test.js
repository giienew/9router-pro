import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { store } = vi.hoisted(() => ({ store: new Map() }));

function makeConn(id) {
  return {
    id,
    provider: "dahl",
    authType: "apikey",
    name: `Key ${id}`,
    email: null,
    priority: 1,
    isActive: true,
    apiKey: `dahl_fake_${id}`,
    providerSpecificData: {},
    lastUsedAt: null,
    consecutiveUseCount: 0,
    testStatus: "active",
    lastError: null,
    errorCode: null,
    lastErrorAt: null,
    backoffLevel: 0,
  };
}

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: vi.fn(async ({ provider, isActive } = {}) =>
    [...store.values()].filter(
      (c) => (!provider || c.provider === provider) && (isActive === undefined || c.isActive === isActive)
    )
  ),
  updateProviderConnection: vi.fn(async (id, patch) => {
    const c = store.get(id);
    if (!c) return null;
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete c[k];
      else c[k] = v;
    }
    return c;
  }),
  getSettings: vi.fn(async () => ({ fallbackStrategy: "pro", providerStrategies: {} })),
  validateApiKey: vi.fn(async () => true),
  getProxyPools: vi.fn(async () => []),
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(async () => ({
    connectionProxyEnabled: false,
    connectionProxyUrl: "",
    connectionNoProxy: "",
    proxyPoolId: null,
    vercelRelayUrl: "",
    strictProxy: false,
  })),
  pickProxyPoolId: vi.fn(() => null),
  resolveRotationPoolIds: vi.fn(() => []),
  resolveProviderLevelProxyPoolId: vi.fn(async () => null),
  resolveEffectiveProxyPoolId: vi.fn(async (_override, _providerId, connectionPoolId) => connectionPoolId || null),
}));

import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  resetStickyCurrent,
} from "../../src/sse/services/auth.js";

const MODEL = "deepseek-ai/DeepSeek-V4-Flash-0731";
const OTHER_MODEL = "zai-org/GLM-5.3-Flash";

describe("pro routing (sticky last 200)", () => {
  beforeEach(() => {
    store.clear();
    resetStickyCurrent();
    store.set("k1", makeConn("k1"));
    store.set("k2", makeConn("k2"));
    store.set("k3", makeConn("k3"));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("fresh pick is first clean key; its 200 makes it sticky", async () => {
    const first = await getProviderCredentials("dahl", null, MODEL);
    expect(first.connectionId).toBe("k1");
    await clearAccountError(first.connectionId, first, MODEL);
    const second = await getProviderCredentials("dahl", null, MODEL);
    const third = await getProviderCredentials("dahl", null, MODEL);
    expect(second.connectionId).toBe("k1");
    expect(third.connectionId).toBe("k1");
  });

  it("error locks sticky, failover moves to next key until 200, new key sticks", async () => {
    const first = await getProviderCredentials("dahl", null, MODEL);
    await clearAccountError(first.connectionId, first, MODEL);
    await markAccountUnavailable("k1", 429, "rate limited", "dahl", MODEL);
    const second = await getProviderCredentials("dahl", new Set(["k1"]), MODEL);
    expect(second.connectionId).toBe("k2");
    await clearAccountError(second.connectionId, second, MODEL);
    const third = await getProviderCredentials("dahl", null, MODEL);
    expect(third.connectionId).toBe("k2");
  });

  it("excluded sticky (mid-request failover) is skipped, not re-picked", async () => {
    const first = await getProviderCredentials("dahl", null, MODEL);
    await clearAccountError(first.connectionId, first, MODEL);
    const retry = await getProviderCredentials("dahl", new Set(["k1"]), MODEL);
    expect(retry.connectionId).toBe("k2");
  });

  it("suspect keys are skipped on fresh pick while clean keys exist", async () => {
    store.get("k1").backoffLevel = 1;
    store.get("k1").lastError = "x";
    store.get("k1").lastErrorAt = new Date().toISOString();
    const first = await getProviderCredentials("dahl", null, MODEL);
    expect(first.connectionId).toBe("k2");
  });
});
