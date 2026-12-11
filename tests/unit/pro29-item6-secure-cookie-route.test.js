// Audit item 6e (pro.29) + issue #6: the SSO state cookies follow the
// transport — Secure on HTTPS, not on plain HTTP (browsers drop Secure
// cookies over http://, which would break the SSO round-trip the same way
// it broke password login). AUTH_COOKIE_SECURE=true/false forces the flag.
// Route-level proof for GET /api/auth/saml/start. (The main dashboard
// session cookie lives in src/lib/auth/dashboardSession.js.)
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  cookieSet: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ set: mocks.cookieSet })),
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({ samlEntryPoint: "https://idp.example.com/sso", samlCert: "cert" })),
}));

vi.mock("@/lib/auth/saml.js", () => ({
  isSamlConfigured: vi.fn(() => true),
  buildSamlAuthorizeUrl: vi.fn(async () => ({ authorizeUrl: "https://idp.example.com/sso?x=1", requestId: "req-1" })),
  getSamlBaseUrl: vi.fn(() => "http://localhost:3000"),
}));

import { GET } from "../../src/app/api/auth/saml/start/route.js";

describe("GET /api/auth/saml/start sets the state cookie Secure per transport", () => {
  const OLD = process.env.AUTH_COOKIE_SECURE;
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => {
    if (OLD === undefined) delete process.env.AUTH_COOKIE_SECURE;
    else process.env.AUTH_COOKIE_SECURE = OLD;
  });

  it("sets saml_state with secure:true behind HTTPS (x-forwarded-proto)", async () => {
    delete process.env.AUTH_COOKIE_SECURE;
    const res = await GET(new Request("http://localhost/api/auth/saml/start", {
      headers: { "x-forwarded-proto": "https" },
    }));
    expect(res.status).toBe(307);
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "saml_state",
      "req-1",
      expect.objectContaining({ secure: true, httpOnly: true, sameSite: "lax" }),
    );
  });

  it("sets saml_state with secure:false on plain HTTP (issue #6)", async () => {
    delete process.env.AUTH_COOKIE_SECURE;
    const res = await GET(new Request("http://203.0.113.10:20127/api/auth/saml/start"));
    expect(res.status).toBe(307);
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "saml_state",
      "req-1",
      expect.objectContaining({ secure: false, httpOnly: true, sameSite: "lax" }),
    );
  });

  it("sets saml_state with secure:false on explicit opt-out, even on HTTPS", async () => {
    process.env.AUTH_COOKIE_SECURE = "false";
    await GET(new Request("http://localhost/api/auth/saml/start", {
      headers: { "x-forwarded-proto": "https" },
    }));
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "saml_state",
      "req-1",
      expect.objectContaining({ secure: false }),
    );
  });

  it("sets saml_state with secure:true when forced, even on plain HTTP", async () => {
    process.env.AUTH_COOKIE_SECURE = "true";
    await GET(new Request("http://203.0.113.10:20127/api/auth/saml/start"));
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "saml_state",
      "req-1",
      expect.objectContaining({ secure: true }),
    );
  });
});
