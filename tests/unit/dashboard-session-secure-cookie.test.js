// Audit item 6e (pro.29) + issue #6: the dashboard session cookie is
// Secure on HTTPS, but NOT on plain HTTP — browsers silently drop Secure
// cookies over http:// (non-localhost), which bricked login on Docker /
// Easypanel deployments reached by IP:port. AUTH_COOKIE_SECURE=true/false
// still forces the flag either way.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
}));

import { shouldUseSecureCookie } from "../../src/lib/auth/dashboardSession.js";

const ORIGINAL_ENV = process.env.AUTH_COOKIE_SECURE;

function req({ url = "http://203.0.113.10:20127/api/auth/login", forwardedProto = null } = {}) {
  return {
    url,
    headers: {
      get: (name) => (name === "x-forwarded-proto" ? forwardedProto : null),
    },
  };
}

describe("shouldUseSecureCookie — Secure follows the transport", () => {
  beforeEach(() => {
    delete process.env.AUTH_COOKIE_SECURE;
  });
  afterEach(() => {
    if (ORIGINAL_ENV === undefined) delete process.env.AUTH_COOKIE_SECURE;
    else process.env.AUTH_COOKIE_SECURE = ORIGINAL_ENV;
  });

  it("is not Secure on a plain-HTTP request (issue #6: browser would drop it)", () => {
    expect(shouldUseSecureCookie(req())).toBe(false);
    expect(shouldUseSecureCookie(req({ forwardedProto: "http" }))).toBe(false);
  });

  it("is Secure on an HTTPS request", () => {
    expect(shouldUseSecureCookie(req({ url: "https://router.example.com/api/auth/login" }))).toBe(true);
  });

  it("is Secure behind a TLS-terminating proxy (x-forwarded-proto: https)", () => {
    expect(shouldUseSecureCookie(req({ url: "http://localhost:20127/api/auth/login", forwardedProto: "https" }))).toBe(true);
    expect(shouldUseSecureCookie(req({ forwardedProto: "https, http" }))).toBe(true);
  });

  it("is not Secure with no request at all (unknown transport must not brick login)", () => {
    expect(shouldUseSecureCookie()).toBe(false);
  });

  it("opts out on explicit AUTH_COOKIE_SECURE=false, even on HTTPS", () => {
    process.env.AUTH_COOKIE_SECURE = "false";
    expect(shouldUseSecureCookie(req({ forwardedProto: "https" }))).toBe(false);
  });

  it("forces Secure on explicit AUTH_COOKIE_SECURE=true, even on plain HTTP", () => {
    process.env.AUTH_COOKIE_SECURE = "true";
    expect(shouldUseSecureCookie(req())).toBe(true);
    expect(shouldUseSecureCookie()).toBe(true);
  });
});
