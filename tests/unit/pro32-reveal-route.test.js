// pro.32 audit — reveal 410 must not cover decrypt failures: a missing
// envelope is a 410 ("key predates the copy feature — regenerate"), an
// envelope that cannot be decrypted is a 503 (server credential key
// missing/wrong). Run from tests/:
//   bun x vitest run unit/pro32-reveal-route.test.js
// Strategy: route handler with its collaborators mocked (same pattern as
// unit/model-test-routing.test.js); the repo-level envelope round-trip is
// covered by unit/pro32-apikey-envelope.test.js.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getApiKeyById: vi.fn(),
  getApiKeyEncById: vi.fn(),
  decryptStoredApiKey: vi.fn(),
  isKeyConfigured: vi.fn(),
  requireDashboardAuth: vi.fn(),
  logAdminEvent: vi.fn(),
  checkDashboardThrottle: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getApiKeyById: mocks.getApiKeyById,
}));

// NOTE: the route imports these two from the repo directly (localDb does
// not re-export them in pro.31) — the mock specifier must match the
// route's import specifier exactly.
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeyEncById: mocks.getApiKeyEncById,
  decryptStoredApiKey: mocks.decryptStoredApiKey,
}));

vi.mock("@/lib/atRestCrypto.js", () => ({
  isKeyConfigured: mocks.isKeyConfigured,
}));

vi.mock("@/lib/admin/requireAdmin.js", () => ({
  requireDashboardAuth: mocks.requireDashboardAuth,
  logAdminEvent: mocks.logAdminEvent,
}));

vi.mock("@/lib/auth/dashboardThrottle", () => ({
  checkDashboardThrottle: mocks.checkDashboardThrottle,
  DASHBOARD_THROTTLE_MAX_TEST: 10,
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

const KEY = { id: "k1", name: "Test Key", isActive: true, expiresAt: null };
const ENVELOPE = JSON.stringify({ v: 1, iv: "aQ==", tag: "bQ==", data: "Yw==" });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireDashboardAuth.mockResolvedValue(true);
  mocks.checkDashboardThrottle.mockReturnValue({ allowed: true, retryAfterSec: 0 });
  mocks.getApiKeyById.mockResolvedValue(KEY);
  mocks.isKeyConfigured.mockReturnValue(true);
});

describe("POST /api/keys/:id/reveal", () => {
  it("returns 401 without a dashboard session", async () => {
    const { POST } = await import("../../src/app/api/keys/[id]/reveal/route.js");
    mocks.requireDashboardAuth.mockResolvedValue(false);

    const res = await POST(new Request("http://localhost/api/keys/k1/reveal", { method: "POST" }), {
      params: { id: "k1" },
    });

    expect(res.status).toBe(401);
    expect(mocks.getApiKeyEncById).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown key", async () => {
    const { POST } = await import("../../src/app/api/keys/[id]/reveal/route.js");
    mocks.getApiKeyById.mockResolvedValue(null);

    const res = await POST(new Request("http://localhost/api/keys/k-nope/reveal", { method: "POST" }), {
      params: { id: "k-nope" },
    });

    expect(res.status).toBe(404);
  });

  it("returns 410 only when NO envelope is stored (key predates the feature)", async () => {
    const { POST } = await import("../../src/app/api/keys/[id]/reveal/route.js");
    mocks.getApiKeyEncById.mockResolvedValue(null);
    mocks.decryptStoredApiKey.mockReturnValue(null);

    const res = await POST(new Request("http://localhost/api/keys/k1/reveal", { method: "POST" }), {
      params: { id: "k1" },
    });

    expect(res.status).toBe(410);
    const body = await res.json();
    expect(body.error).toContain("Regenerate");
  });

  it("returns 503 — not 410 — when an envelope exists but decryption fails and no credential key is configured", async () => {
    const { POST } = await import("../../src/app/api/keys/[id]/reveal/route.js");
    mocks.getApiKeyEncById.mockResolvedValue(ENVELOPE);
    mocks.decryptStoredApiKey.mockReturnValue(null);
    mocks.isKeyConfigured.mockReturnValue(false);

    const res = await POST(new Request("http://localhost/api/keys/k1/reveal", { method: "POST" }), {
      params: { id: "k1" },
    });

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toContain("PRO_CREDENTIAL_KEY");
    expect(body.error).not.toContain(ENVELOPE);
  });

  it("returns 503 — not 410 — when an envelope exists but the credential key does not match it", async () => {
    const { POST } = await import("../../src/app/api/keys/[id]/reveal/route.js");
    mocks.getApiKeyEncById.mockResolvedValue(ENVELOPE);
    mocks.decryptStoredApiKey.mockReturnValue(null);
    mocks.isKeyConfigured.mockReturnValue(true);

    const res = await POST(new Request("http://localhost/api/keys/k1/reveal", { method: "POST" }), {
      params: { id: "k1" },
    });

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toContain("tidak cocok");
    expect(body.error).not.toContain(ENVELOPE);
  });

  it("reveals the raw key and logs the event when the envelope decrypts", async () => {
    const { POST } = await import("../../src/app/api/keys/[id]/reveal/route.js");
    mocks.getApiKeyEncById.mockResolvedValue(ENVELOPE);
    mocks.decryptStoredApiKey.mockReturnValue("sk-raw-key-value");

    const res = await POST(new Request("http://localhost/api/keys/k1/reveal", { method: "POST" }), {
      params: { id: "k1" },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ key: "sk-raw-key-value" });
    expect(mocks.logAdminEvent).toHaveBeenCalledWith(
      "api-key-revealed",
      expect.stringContaining("Test Key")
    );
  });

  it("returns 429 when the dashboard throttle denies the call", async () => {
    const { POST } = await import("../../src/app/api/keys/[id]/reveal/route.js");
    mocks.checkDashboardThrottle.mockReturnValue({ allowed: false, retryAfterSec: 30 });

    const res = await POST(new Request("http://localhost/api/keys/k1/reveal", { method: "POST" }), {
      params: { id: "k1" },
    });

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(mocks.getApiKeyById).not.toHaveBeenCalled();
  });
});
