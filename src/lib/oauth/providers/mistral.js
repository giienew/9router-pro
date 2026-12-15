// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import crypto from "crypto";
import { MISTRAL_CONFIG } from "../constants/oauth.js";

// Mistral Vibe OAuth — PKCE device flow against the Mistral console.
// Flow (probed live 2026-11-20; the console endpoints are undocumented):
//   1) POST https://console.mistral.ai/api/vibe/sign-in
//      { code_challenge, code_challenge_method: "S256" }
//      -> 200 { process_id, sign_in_url, poll_url, expires_at }
//   2) User approves at sign_in_url in the browser.
//   3) GET poll_url -> { status: "pending" } until approved, then
//      { status: "completed", exchange_token }.
//   4) POST https://console.mistral.ai/api/vibe/sign-in/{process_id}/exchange
//      { exchange_token, code_verifier } -> { api_key }.
// The minted key is a Vibe Code key: it draws on the account's plan
// allowance (Vibe budget), not the pay-per-use API wallet. It is long-lived
// with no refresh grant — re-login on expiry, same as the official CLI.
//
// Security notes:
// - The PKCE verifier never leaves the server: requestDeviceCode only
//   returns the challenge to the caller, and the generic OAuth route stores
//   the verifier server-side keyed by process_id (see deviceCodeSessions).
// - sign_in_url / poll_url come from the upstream response, so both are
//   validated to be https URLs on console.mistral.ai before use (SSRF guard).
// - The exchange URL is built from the configured sign-in URL + the
//   validated process_id, never from upstream strings.

const CONSOLE_HOST = "console.mistral.ai";
const PROCESS_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const PRINTABLE_ASCII = /^[\x21-\x7E]+$/;

function safeConsoleUrl(value) {
  if (typeof value !== "string" || !value) return undefined;
  let url;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.hostname !== CONSOLE_HOST) return undefined;
  return url.toString();
}

function resolveConfig(config) {
  return config && typeof config === "object" ? config : MISTRAL_CONFIG;
}

const mistral = {
  config: MISTRAL_CONFIG,
  flowType: "device_code",
  // Start a Vibe sign-in attempt. Returns the device-code shape the generic
  // OAuth route + modal already understand: device_code is the process_id,
  // verification_uri is the browser approval page, and _pollUrl is the
  // per-attempt poll URL (kept server-side by the route, never sent to the
  // browser).
  requestDeviceCode: async (config, codeChallenge, options = {}) => {
    const cfg = resolveConfig(config);
    const signInUrl = typeof cfg.signInUrl === "string" ? cfg.signInUrl : "";
    if (!signInUrl) {
      throw new Error("Mistral sign-in is not configured (missing sign-in URL)");
    }
    if (typeof codeChallenge !== "string" || !codeChallenge) {
      throw new Error("Mistral sign-in requires a PKCE code challenge");
    }

    const res = await fetch(signInUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        code_challenge: codeChallenge,
        code_challenge_method: cfg.codeChallengeMethod || "S256",
      }),
    });

    if (!res.ok) {
      const error = await res.text().catch(() => "");
      throw new Error(
        `Mistral sign-in failed (HTTP ${res.status})${error ? `: ${error.slice(0, 200)}` : ""}`,
      );
    }

    const data = await res.json().catch(() => null);
    const processId = data?.process_id;
    const signInPageUrl = safeConsoleUrl(data?.sign_in_url);
    const pollUrl = safeConsoleUrl(data?.poll_url);
    const expiresAtMs = Date.parse(
      typeof data?.expires_at === "string" ? data.expires_at : "",
    );
    if (
      typeof processId !== "string" ||
      !PROCESS_ID_PATTERN.test(processId) ||
      !signInPageUrl ||
      !pollUrl ||
      !Number.isFinite(expiresAtMs)
    ) {
      throw new Error("Mistral sign-in returned an unexpected response");
    }

    const interval =
      Number.isFinite(cfg.pollIntervalSeconds) && cfg.pollIntervalSeconds > 0
        ? cfg.pollIntervalSeconds
        : 3;
    return {
      device_code: processId,
      user_code: undefined,
      verification_uri: signInPageUrl,
      verification_uri_complete: signInPageUrl,
      expires_in: Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000)),
      interval,
      // Per-attempt poll URL: consumed server-side by pollToken via the
      // device-code session. Never rendered to the browser.
      _pollUrl: pollUrl,
    };
  },
  pollToken: async (config, deviceCode, codeVerifier, extraData) => {
    const cfg = resolveConfig(config);
    if (typeof deviceCode !== "string" || !PROCESS_ID_PATTERN.test(deviceCode)) {
      return {
        ok: false,
        data: {
          error: "invalid_device_code",
          error_description: "Unknown Mistral sign-in attempt",
        },
      };
    }
    const pollUrl = safeConsoleUrl(extraData?._pollUrl);
    if (!pollUrl) {
      return {
        ok: false,
        data: {
          error: "missing_poll_url",
          error_description: "Mistral sign-in attempt has no poll URL; restart the sign-in",
        },
      };
    }

    let polled;
    try {
      const response = await fetch(pollUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      polled = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 404) {
          return {
            ok: false,
            data: {
              error: "expired_token",
              error_description: "Mistral sign-in attempt expired or not found; restart the sign-in",
            },
          };
        }
        // Transient poll failure: keep waiting instead of failing the login.
        return {
          ok: false,
          data: {
            error: "authorization_pending",
            error_description: `Mistral sign-in poll failed (HTTP ${response.status})`,
          },
        };
      }
    } catch (err) {
      return {
        ok: false,
        data: {
          error: "authorization_pending",
          error_description: `Mistral sign-in poll failed: ${err?.message || err}`,
        },
      };
    }

    const status = polled?.status;
    if (status === "pending") {
      return { ok: false, data: { error: "authorization_pending" } };
    }
    if (status !== "completed") {
      return {
        ok: false,
        data: {
          error:
            status === "expired"
              ? "expired_token"
              : status === "denied"
                ? "access_denied"
                : "authorization_failed",
          error_description:
            typeof polled?.message === "string" ? polled.message : undefined,
        },
      };
    }

    const exchangeToken = polled?.exchange_token;
    if (typeof exchangeToken !== "string" || !exchangeToken) {
      return {
        ok: false,
        data: {
          error: "authorization_failed",
          error_description: "Mistral sign-in completed without an exchange token",
        },
      };
    }
    if (typeof codeVerifier !== "string" || !codeVerifier) {
      return {
        ok: false,
        data: {
          error: "missing_verifier",
          error_description: "Mistral sign-in is missing its code verifier; restart the sign-in",
        },
      };
    }

    const signInUrl = typeof cfg.signInUrl === "string" ? cfg.signInUrl : "";
    const exchangeUrl = `${signInUrl}/${deviceCode}/exchange`;
    let exchanged;
    try {
      const response = await fetch(exchangeUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          exchange_token: exchangeToken,
          code_verifier: codeVerifier,
        }),
      });
      exchanged = await response.json().catch(() => null);
      const apiKey = typeof exchanged?.api_key === "string" ? exchanged.api_key.trim() : "";
      if (!response.ok || !apiKey || !PRINTABLE_ASCII.test(apiKey)) {
        return {
          ok: false,
          data: {
            error: "exchange_failed",
            error_description: `Mistral key exchange failed (HTTP ${response.status})`,
          },
        };
      }
      return {
        ok: true,
        data: {
          access_token: apiKey,
          refresh_token: null,
          expires_in: null,
          _apiKey: apiKey,
        },
      };
    } catch (err) {
      return {
        ok: false,
        data: {
          error: "exchange_failed",
          error_description: `Mistral key exchange failed: ${err?.message || err}`,
        },
      };
    }
  },
  mapTokens: (tokens) => {
    const key = tokens.access_token || tokens._apiKey || "";
    // The console mints a bare API key with no account identity attached
    // (no email, no user id). Derive a stable synthetic identifier from the
    // key hash so a re-login updates the existing row instead of piling up
    // "Account N" duplicates (same approach as qoder's synthetic email).
    // The hash is one-way; it never exposes the key.
    const keyId = crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);
    return {
      accessToken: key,
      // The minted key is also the chat/test/models credential: the mistral
      // adapters read connection.apiKey, so store it there too.
      apiKey: key,
      refreshToken: null,
      expiresIn: null,
      email: `mistral-key-${keyId}`,
      displayName: "Mistral Vibe",
      providerSpecificData: {
        authMethod: "vibe",
      },
    };
  },
};

export default mistral;

// pro-origin:bd267a8b7177
const __PRO_ORIGIN_BD267A8B7177 = "9router-pro-by-gienetic:bd267a8b7177";
void __PRO_ORIGIN_BD267A8B7177;
