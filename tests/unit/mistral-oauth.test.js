import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
  default: vi.fn(),
}));

import mistralProvider from "../../src/lib/oauth/providers/mistral.js";
import { getProvider, generateAuthData, requestDeviceCode, pollForToken } from "../../src/lib/oauth/providers";
import { MISTRAL_CONFIG } from "../../src/lib/oauth/constants/oauth.js";
import { PROVIDERS as TRANSPORTS, PROVIDER_OAUTH } from "../../open-sse/providers/index.js";
import {
  USAGE_SUPPORTED_PROVIDERS,
  USAGE_APIKEY_PROVIDERS,
  OAUTH_PROVIDERS,
} from "../../src/shared/constants/providers.js";

const SIGN_IN_URL = "https://console.mistral.ai/api/vibe/sign-in";
const PROCESS_ID = "a682f67f-9fef-4735-94a4-b5714338b85d";
const POLL_URL = "https://console.mistral.ai/api/vibe/sign-in/poll/BfrmHmC7rtrTRqSpumi91bMNy_VbFCdK";
const SIGN_IN_PAGE = `https://console.mistral.ai/codestral/cli/authenticate?process_id=${PROCESS_ID}&complete_token=tok123`;
const MINTED_KEY = "mistral-vibe-key-abc123";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createResponse(overrides = {}) {
  return jsonResponse({
    process_id: PROCESS_ID,
    sign_in_url: SIGN_IN_PAGE,
    poll_url: POLL_URL,
    expires_at: new Date(Date.now() + 300000).toISOString(),
    ...overrides,
  });
}

describe("mistral registry entry (dual-auth)", () => {
  it("is an oauth+apikey provider with usage enabled", () => {
    expect(OAUTH_PROVIDERS.mistral).toBeDefined();
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("mistral");
    expect(USAGE_APIKEY_PROVIDERS).toContain("mistral");
    expect(PROVIDER_OAUTH.mistral).toBeDefined();
    expect(PROVIDER_OAUTH.mistral.signInUrl).toBe(SIGN_IN_URL);
    expect(PROVIDER_OAUTH.mistral.codeChallengeMethod).toBe("S256");
  });

  it("keeps the direct api.mistral.ai transport (no separate gateway)", () => {
    expect(TRANSPORTS.mistral.baseUrl).toBe("https://api.mistral.ai/v1/chat/completions");
    expect(TRANSPORTS.mistral.validateUrl).toBe("https://api.mistral.ai/v1/models");
    expect(TRANSPORTS.mistral.usage.subscriptionUrl).toBe(
      "https://api.mistral.ai/v1/billing/subscription",
    );
    expect(TRANSPORTS.mistral.usage.budgetUrl).toBe(
      "https://api.mistral.ai/v1/billing/budget",
    );
  });

  it("is wired into the generic OAuth provider registry", () => {
    expect(getProvider("mistral")).toBe(mistralProvider);
    expect(mistralProvider.flowType).toBe("device_code");
    expect(MISTRAL_CONFIG.signInUrl).toBe(SIGN_IN_URL);
  });
});

describe("mistral OAuth flow (Vibe PKCE device flow)", () => {
  let calls;

  beforeEach(() => {
    calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init = {}) => {
        const entry = { url: String(url), method: init.method || "GET", init };
        calls.push(entry);
        const u = new URL(url);

        if (u.href === SIGN_IN_URL) {
          return createResponse();
        }
        if (u.href === POLL_URL) {
          if (globalThis.__mistralPollState === "completed") {
            return jsonResponse({ status: "completed", exchange_token: "ex-token-1" });
          }
          if (globalThis.__mistralPollState === "denied") {
            return jsonResponse({ status: "denied", message: "User denied the request" });
          }
          if (globalThis.__mistralPollState === "expired") {
            return jsonResponse({ status: "expired" });
          }
          return jsonResponse({ status: "pending" });
        }
        if (u.href === `${SIGN_IN_URL}/${PROCESS_ID}/exchange`) {
          const body = JSON.parse(init.body);
          if (body.exchange_token !== "ex-token-1") {
            return jsonResponse({ error: "invalid exchange token" }, 400);
          }
          if (typeof body.code_verifier !== "string" || body.code_verifier.length < 43) {
            return jsonResponse({ error: "bad verifier" }, 400);
          }
          return jsonResponse({ api_key: MINTED_KEY });
        }
        return jsonResponse({ error: "not found" }, 404);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete globalThis.__mistralPollState;
  });

  it("starts a sign-in with a real S256 challenge and returns the device shape", async () => {
    const authData = await generateAuthData("mistral", null);
    expect(authData.flowType).toBe("device_code");
    expect(authData.authUrl).toBeNull();
    expect(authData.codeChallenge).toHaveLength(43);
    expect(authData.codeVerifier).toHaveLength(43);

    const device = await requestDeviceCode("mistral", authData.codeChallenge);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(SIGN_IN_URL);
    expect(calls[0].method).toBe("POST");
    const body = JSON.parse(calls[0].init.body);
    expect(body).toEqual({
      code_challenge: authData.codeChallenge,
      code_challenge_method: "S256",
    });

    expect(device.device_code).toBe(PROCESS_ID);
    expect(device.verification_uri).toBe(SIGN_IN_PAGE);
    expect(device.verification_uri_complete).toBe(SIGN_IN_PAGE);
    expect(device.user_code).toBeUndefined();
    expect(device.expires_in).toBeGreaterThan(0);
    expect(device.expires_in).toBeLessThanOrEqual(300);
    expect(device.interval).toBe(3);
    expect(device._pollUrl).toBe(POLL_URL);
    expect(device.codeVerifier).toBeUndefined();
  });

  it("polls pending until approved, then exchanges for the minted key", async () => {
    const authData = await generateAuthData("mistral", null);
    const device = await requestDeviceCode("mistral", authData.codeChallenge);

    globalThis.__mistralPollState = "pending";
    const pending = await pollForToken("mistral", device.device_code, authData.codeVerifier, {
      _pollUrl: device._pollUrl,
    });
    expect(pending.success).toBe(false);
    expect(pending.error).toBe("authorization_pending");

    globalThis.__mistralPollState = "completed";
    const done = await pollForToken("mistral", device.device_code, authData.codeVerifier, {
      _pollUrl: device._pollUrl,
    });
    expect(done.success).toBe(true);
    expect(done.tokens.accessToken).toBe(MINTED_KEY);
    expect(done.tokens.apiKey).toBe(MINTED_KEY);
    expect(done.tokens.refreshToken).toBeNull();
    expect(done.tokens.expiresIn).toBeNull();
    expect(done.tokens.displayName).toBe("Mistral Vibe");
    // Re-login with the same key maps to the same synthetic identity.
    expect(done.tokens.email).toMatch(/^mistral-key-[0-9a-f]{12}$/);
    expect(done.tokens.providerSpecificData.authMethod).toBe("vibe");
  });

  it("maps a different key to a different synthetic identity", async () => {
    const a = mistralProvider.mapTokens({ access_token: "key-one", _apiKey: "key-one" });
    const b = mistralProvider.mapTokens({ access_token: "key-two", _apiKey: "key-two" });
    expect(a.email).not.toBe(b.email);
    expect(a.accessToken).toBe("key-one");
    expect(a.apiKey).toBe("key-one");
  });

  it("rejects a sign-in response with an off-host approval URL (SSRF guard)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => createResponse({ sign_in_url: "https://evil.example/x" })),
    );
    const authData = await generateAuthData("mistral", null);
    await expect(requestDeviceCode("mistral", authData.codeChallenge)).rejects.toThrow(
      /unexpected response/,
    );
  });

  it("rejects a sign-in response with a malformed process id", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => createResponse({ process_id: "../../etc/passwd" })),
    );
    const authData = await generateAuthData("mistral", null);
    await expect(requestDeviceCode("mistral", authData.codeChallenge)).rejects.toThrow(
      /unexpected response/,
    );
  });

  it("rejects a sign-in create failure with the upstream status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ detail: "bad challenge" }, 422)),
    );
    const authData = await generateAuthData("mistral", null);
    await expect(requestDeviceCode("mistral", authData.codeChallenge)).rejects.toThrow(
      /HTTP 422/,
    );
  });

  it("reports denied and expired polls as terminal errors", async () => {
    const authData = await generateAuthData("mistral", null);
    const device = await requestDeviceCode("mistral", authData.codeChallenge);

    globalThis.__mistralPollState = "denied";
    const denied = await pollForToken("mistral", device.device_code, authData.codeVerifier, {
      _pollUrl: device._pollUrl,
    });
    expect(denied.success).toBe(false);
    expect(denied.error).toBe("access_denied");
    expect(denied.errorDescription).toBe("User denied the request");

    globalThis.__mistralPollState = "expired";
    const expired = await pollForToken("mistral", device.device_code, authData.codeVerifier, {
      _pollUrl: device._pollUrl,
    });
    expect(expired.success).toBe(false);
    expect(expired.error).toBe("expired_token");
  });

  it("fails clearly when the poll URL is missing instead of fetching blindly", async () => {
    const authData = await generateAuthData("mistral", null);
    const result = await pollForToken("mistral", PROCESS_ID, authData.codeVerifier, {});
    expect(result.success).toBe(false);
    expect(result.error).toBe("missing_poll_url");
    // No console fetch was attempted without a poll URL.
    expect(calls.filter((c) => c.url.startsWith("https://console.mistral.ai"))).toHaveLength(0);
  });

  it("fails clearly when the exchange returns no usable key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.href === SIGN_IN_URL) return createResponse();
        if (u.href === POLL_URL) {
          return jsonResponse({ status: "completed", exchange_token: "ex-token-1" });
        }
        if (u.href === `${SIGN_IN_URL}/${PROCESS_ID}/exchange`) {
          return jsonResponse({ api_key: "" });
        }
        return jsonResponse({ error: "not found" }, 404);
      }),
    );
    const authData = await generateAuthData("mistral", null);
    const device = await requestDeviceCode("mistral", authData.codeChallenge);
    const result = await pollForToken("mistral", device.device_code, authData.codeVerifier, {
      _pollUrl: device._pollUrl,
    });
    expect(result.success).toBe(false);
    expect(result.error).toBe("exchange_failed");
  });
});
