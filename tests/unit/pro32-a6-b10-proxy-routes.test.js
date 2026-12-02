// pro.32 audit A6 + B10 — expired keys through the server-side proxies +
// Run test / Basic Chat service-token proxy port.
// Run from tests/:
//   bun x vitest run unit/pro32-a6-b10-proxy-routes.test.js
// Strategy: route handlers with their collaborators mocked (same pattern as
// unit/model-test-routing.test.js) — the DB is NOT involved; expiry is
// decided from the record's expiresAt exactly as the /v1 path decides it
// from the stored row.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getApiKeyById: vi.fn(),
  // Mirror of the real isKeyExpired (src/lib/db/repos/apiKeysRepo.js):
  // expired only when expiresAt parses to a date in the past.
  isKeyExpired: vi.fn((expiresAt) => {
    if (!expiresAt) return false;
    const t = new Date(expiresAt).getTime();
    return Number.isFinite(t) && t <= Date.now();
  }),
  checkDashboardThrottle: vi.fn(),
  enforceKeyAccess: vi.fn(),
  getInternalApiToken: vi.fn(),
  getConsistentMachineId: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getApiKeyById: mocks.getApiKeyById,
  isKeyExpired: mocks.isKeyExpired,
}));

vi.mock("@/lib/auth/dashboardThrottle", () => ({
  checkDashboardThrottle: mocks.checkDashboardThrottle,
  DASHBOARD_THROTTLE_MAX_TEST: 10,
}));

vi.mock("@/sse/services/keyAccess.js", () => ({
  enforceKeyAccess: mocks.enforceKeyAccess,
}));

vi.mock("@/lib/auth/internalToken.js", () => ({
  getInternalApiToken: mocks.getInternalApiToken,
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));

vi.mock("@/shared/constants/config", () => ({
  UPDATER_CONFIG: { appPort: 3000 },
}));

vi.mock("next/server", () => ({
  NextResponse: {
    json(body, init = {}) {
      return new Response(JSON.stringify(body), {
        status: init.status || 200,
        headers: { "Content-Type": "application/json", ...(init.headers || {}) },
      });
    },
  },
}));

const originalFetch = global.fetch;
const originalPort = process.env.PORT;

const ACTIVE_KEY = {
  id: "k-active",
  name: "Active",
  isActive: true,
  expiresAt: null,
  access: { restricted: false, allow: [] },
};
const EXPIRED_KEY = {
  ...ACTIVE_KEY,
  id: "k-expired",
  name: "Expired",
  expiresAt: "2020-01-01T00:00:00.000Z",
};
const DISABLED_KEY = { ...ACTIVE_KEY, id: "k-disabled", name: "Disabled", isActive: false };
const RESTRICTED_KEY = {
  ...ACTIVE_KEY,
  id: "k-restricted",
  name: "Restricted",
  access: { restricted: true, allow: ["openai/gpt-5"] },
};

function postJson(url, body) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.PORT;
  mocks.checkDashboardThrottle.mockReturnValue({ allowed: true, retryAfterSec: 0 });
  mocks.enforceKeyAccess.mockResolvedValue(null);
  mocks.getInternalApiToken.mockResolvedValue("internal-token");
  mocks.getConsistentMachineId.mockResolvedValue("cli-token");
  mocks.getApiKeyById.mockResolvedValue(ACTIVE_KEY);
  global.fetch = vi.fn();
});

afterEach(() => {
  global.fetch = originalFetch;
  if (originalPort === undefined) delete process.env.PORT;
  else process.env.PORT = originalPort;
});

describe("POST /api/basic-chat/completions (B10 port + A6 expiry)", () => {
  it("rejects an expired key with 403 and never calls /v1", async () => {
    const { POST } = await import("../../src/app/api/basic-chat/completions/route.js");
    mocks.getApiKeyById.mockResolvedValue(EXPIRED_KEY);

    const res = await POST(postJson("http://localhost/api/basic-chat/completions", {
      keyId: "k-expired",
      model: "openai/gpt-5",
      messages: [{ role: "user", content: "hi" }],
    }));

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "Key is expired" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("rejects a disabled key with 400 and a missing key with 404", async () => {
    const { POST } = await import("../../src/app/api/basic-chat/completions/route.js");

    mocks.getApiKeyById.mockResolvedValue(DISABLED_KEY);
    const disabled = await POST(postJson("http://localhost/api/basic-chat/completions", {
      keyId: "k-disabled",
      model: "openai/gpt-5",
      messages: [{ role: "user", content: "hi" }],
    }));
    expect(disabled.status).toBe(400);
    expect(await disabled.json()).toMatchObject({ error: "Key is disabled" });

    mocks.getApiKeyById.mockResolvedValue(null);
    const missing = await POST(postJson("http://localhost/api/basic-chat/completions", {
      keyId: "k-nope",
      model: "openai/gpt-5",
      messages: [{ role: "user", content: "hi" }],
    }));
    expect(missing.status).toBe(404);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("proxies a valid key through /v1 with the internal token and streams the SSE body", async () => {
    const { POST } = await import("../../src/app/api/basic-chat/completions/route.js");
    global.fetch.mockResolvedValue(new Response("data: {\"choices\":[]}\n\n", {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }));

    const res = await POST(postJson("http://localhost/api/basic-chat/completions", {
      keyId: "k-active",
      model: "openai/gpt-5",
      messages: [{ role: "user", content: "hi" }],
    }));

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/event-stream");
    expect(await res.text()).toContain("data:");
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toContain("/api/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer internal-token");
    expect(init.headers["x-9r-cli-token"]).toBe("cli-token");
    expect(JSON.parse(init.body)).toMatchObject({
      model: "openai/gpt-5",
      stream: true,
      messages: [{ role: "user", content: "hi" }],
    });
  });

  it("enforces a restricted key's allow-list before proxying", async () => {
    const { POST } = await import("../../src/app/api/basic-chat/completions/route.js");
    mocks.getApiKeyById.mockResolvedValue(RESTRICTED_KEY);
    mocks.enforceKeyAccess.mockResolvedValue(
      new Response(JSON.stringify({ error: "Model not allowed for this key" }), { status: 403 })
    );

    const res = await POST(postJson("http://localhost/api/basic-chat/completions", {
      keyId: "k-restricted",
      model: "anthropic/claude-x",
      messages: [{ role: "user", content: "hi" }],
    }));

    expect(res.status).toBe(403);
    expect(mocks.enforceKeyAccess).toHaveBeenCalledWith(
      expect.objectContaining({ keyId: "k-restricted", allow: ["openai/gpt-5"] }),
      "anthropic/claude-x"
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("returns 429 when the dashboard throttle denies the call", async () => {
    const { POST } = await import("../../src/app/api/basic-chat/completions/route.js");
    mocks.checkDashboardThrottle.mockReturnValue({ allowed: false, retryAfterSec: 30 });

    const res = await POST(postJson("http://localhost/api/basic-chat/completions", {
      keyId: "k-active",
      model: "openai/gpt-5",
      messages: [{ role: "user", content: "hi" }],
    }));

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe("POST /api/prompt-injection/test (B10 port + A6 expiry)", () => {
  it("rejects an expired key with 403 and never calls /v1", async () => {
    const { POST } = await import("../../src/app/api/prompt-injection/test/route.js");
    mocks.getApiKeyById.mockResolvedValue(EXPIRED_KEY);

    const res = await POST(postJson("http://localhost/api/prompt-injection/test", {
      keyId: "k-expired",
      model: "openai/gpt-5",
      prompt: "test prompt",
    }));

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "Key is expired" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("runs a valid test through /v1 with the internal token and returns the upstream JSON", async () => {
    const { POST } = await import("../../src/app/api/prompt-injection/test/route.js");
    global.fetch.mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: "injected reply" } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    const res = await POST(postJson("http://localhost/api/prompt-injection/test", {
      keyId: "k-active",
      model: "openai/gpt-5",
      prompt: "test prompt",
    }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      choices: [{ message: { content: "injected reply" } }],
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toContain("/api/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer internal-token");
    expect(JSON.parse(init.body)).toMatchObject({
      model: "openai/gpt-5",
      stream: false,
      messages: [{ role: "user", content: "test prompt" }],
    });
  });

  it("passes an upstream error through with its status", async () => {
    const { POST } = await import("../../src/app/api/prompt-injection/test/route.js");
    global.fetch.mockResolvedValue(new Response(JSON.stringify({
      error: { message: "provider overloaded" },
    }), { status: 502, headers: { "Content-Type": "application/json" } }));

    const res = await POST(postJson("http://localhost/api/prompt-injection/test", {
      keyId: "k-active",
      model: "openai/gpt-5",
      prompt: "test prompt",
    }));

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "provider overloaded" });
  });

  it("returns 429 when the dashboard throttle denies the call", async () => {
    const { POST } = await import("../../src/app/api/prompt-injection/test/route.js");
    mocks.checkDashboardThrottle.mockReturnValue({ allowed: false, retryAfterSec: 15 });

    const res = await POST(postJson("http://localhost/api/prompt-injection/test", {
      keyId: "k-active",
      model: "openai/gpt-5",
      prompt: "test prompt",
    }));

    expect(res.status).toBe(429);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
