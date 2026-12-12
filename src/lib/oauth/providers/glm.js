import crypto from "crypto";
import { GLM_OAUTH_CONFIG } from "../constants/oauth.js";

// Zai GLM Coding OAuth — CLI polling flow (mirrors the official
// ZCode CLI, apps/zcode-cli packages/adapters/src/auth/cli-oauth.ts +
// coding-plan-api-key.ts). No PKCE and no local callback server:
//
//   1) POST {cliInitUrl}   Authorization: Bearer <pollToken>  {"provider":"zai"}
//        → { code: 0, data: { authorize_url, flow_id, poll_interval_sec, expires_at } }
//   2) Browser opens authorize_url; user signs in with the Z.ai account
//   3) GET {cliPollUrl}/<flow_id>   Authorization: Bearer <pollToken>
//        → { data: { status: "pending" } } until
//          { data: { status: "ready", token, user, accessToken, refreshToken? } }
//   4) accessToken (Z.AI OAuth token) → POST {businessLoginUrl} {"token": ...}
//        → { data: { access_token } } (platform business JWT)
//   5) Business JWT → coding-plan API key via getCustomerInfo → api_keys
//      list/create("zcode-api-key") → copy → "apiKey.secretKey"
//
// The coding-plan API key is the long-lived model credential; the ZAI OAuth
// provider has no refresh_token grant, so expiry means re-login (same as the
// official CLI). zcode JWT + business token ride along in providerSpecificData
// for quota/usage and debugging.
const glm = {
  config: GLM_OAUTH_CONFIG,
  flowType: "device_code",
  requestDeviceCode: async (config) => {
    const pollToken = crypto.randomBytes(32).toString("hex");
    const response = await fetch(config.cliInitUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pollToken}`,
      },
      body: JSON.stringify({ provider: config.providerId || "zai" }),
    });
    if (!response.ok) {
      const error = await response.text();
      throw new Error(`ZCode OAuth init failed: ${error}`);
    }
    const payload = await response.json();
    if (!isSuccessCode(payload.code) || !payload.data) {
      throw new Error(payload.msg || "ZCode OAuth init returned no data");
    }
    const data = payload.data;
    if (!data.flow_id || !data.authorize_url) {
      throw new Error("ZCode OAuth init response missing flow_id/authorize_url");
    }
    return {
      device_code: data.flow_id,
      verification_uri: data.authorize_url,
      // expires_at is upstream-absolute; surface a relative deadline for the UI
      expires_in: relativeSeconds(data.expires_at) ?? 300,
      interval: data.poll_interval_sec || 3,
      _zcodePollToken: pollToken,
    };
  },
  pollToken: async (config, deviceCode, _codeVerifier, extraData) => {
    const pollToken = extraData?._zcodePollToken;
    if (!pollToken) {
      return {
        ok: true,
        data: {
          error: "access_denied",
          error_description: "Missing ZCode poll token — restart the login flow",
        },
      };
    }

    const response = await fetch(`${config.cliPollUrl}/${encodeURIComponent(deviceCode)}`, {
      headers: { Authorization: `Bearer ${pollToken}` },
    });
    if (!response.ok) {
      // Upstream answers HTTP 400 {code:3004,msg:"invalid_flow"} when the
      // 5-minute flow expired or was superseded — surface that as an
      // expired token so the modal restarts the flow instead of showing a
      // raw HTTP error.
      let payload = null;
      try {
        payload = await response.json();
      } catch {}
      if (payload?.msg === "invalid_flow" || payload?.code === 3004) {
        return {
          ok: true,
          data: {
            error: "expired_token",
            error_description:
              "Login flow expired — Z.ai flows last 5 minutes. A fresh login tab was opened; finish signing in there.",
          },
        };
      }
      return {
        ok: true,
        data: {
          error: "access_denied",
          error_description: payload?.msg
            ? `ZCode poll failed: ${payload.msg}`
            : `ZCode poll failed (HTTP ${response.status})`,
        },
      };
    }

    const payload = await response.json();
    if (!isSuccessCode(payload.code)) {
      return {
        ok: true,
        data: { error: "access_denied", error_description: payload.msg || "ZCode poll failed" },
      };
    }

    const data = payload.data || {};
    if (data.status === "pending") {
      return { ok: true, data: { error: "authorization_pending" } };
    }
    if (data.status === "failed") {
      return {
        ok: true,
        data: {
          error: "access_denied",
          error_description: "ZCode authorization failed or was cancelled",
        },
      };
    }
    if (data.status !== "ready") {
      return {
        ok: true,
        data: { error: "authorization_pending", error_description: `Unknown status: ${data.status}` },
      };
    }

    // ready payload nests the ZAI OAuth tokens under data[providerId] (see
    // apps/zcode-cli cli-oauth.ts parseReadyData): { status:"ready", token,
    // user, zai: { access_token, refresh_token? } }. Fall back to top-level
    // fields for resilience against payload drift.
    const providerData = data[config.providerId] || data[data.providerId] || {};
    const zaiAccessToken =
      providerData.access_token ||
      providerData.accessToken ||
      data.accessToken ||
      data.access_token;
    if (!zaiAccessToken) {
      return {
        ok: true,
        data: {
          error: "access_denied",
          error_description: "ZCode poll response missing access token",
        },
      };
    }

    // ready.accessToken is the Z.AI OAuth token — derive the coding-plan API key
    const { planApiKey, businessToken } = await resolveCodingPlanApiKey(config, zaiAccessToken, data.token);

    return {
      ok: true,
      data: {
        access_token: planApiKey,
        _zcodeJwtToken: data.token || "",
        _zaiBusinessToken: businessToken,
        _zaiRefreshToken:
          providerData.refresh_token || providerData.refreshToken || data.refresh_token || data.refreshToken || "",
        _zcodeUser: data.user || {},
      },
    };
  },
  mapTokens: (tokens) => {
    const user = tokens._zcodeUser || {};
    const displayName = user.name || user.email || null;
    return {
      accessToken: tokens.access_token,
      refreshToken: null,
      email: user.email || null,
      ...(displayName ? { displayName } : {}),
      providerSpecificData: {
        authMethod: "cli_poll",
        username: user.name || undefined,
        userId: user.user_id || undefined,
        zcodeJwtToken: tokens._zcodeJwtToken || undefined,
        zaiBusinessToken: tokens._zaiBusinessToken || undefined,
        ...(tokens._zaiRefreshToken ? { zaiRefreshToken: tokens._zaiRefreshToken } : {}),
      },
    };
  },
};

// Business JWT → coding-plan API key ("apiKey.secretKey"). Mirrors ZCode CLI
// coding-plan-api-key.ts: getCustomerInfo → default org/project → api_keys
// list/create("zcode-api-key") → copy → secretKey.
async function resolveCodingPlanApiKey(config, zaiAccessToken, zcodeJwt) {
  const businessToken = await exchangeBusinessToken(config, zaiAccessToken);
  const authHeaders = {
    Authorization: `Bearer ${businessToken}`,
    "Content-Type": "application/json",
  };

  const customerInfo = await fetchBusinessJson(
    `${config.apiBaseUrl}/api/biz/customer/getCustomerInfo`,
    { headers: authHeaders },
    "customer info"
  );
  const location = pickOrgAndProject(customerInfo);
  if (!location) {
    throw new Error("Unable to resolve Z.ai organization and project for the coding plan");
  }

  const listUrl =
    `${config.apiBaseUrl}/api/biz/v1/organization/${location.organizationId}` +
    `/projects/${location.projectId}/api_keys`;
  const keys = (await fetchBusinessJson(listUrl, { headers: authHeaders }, "api keys")) || [];
  let keyEntry = Array.isArray(keys)
    ? keys.find((item) => item?.name === config.planApiKeyName)
    : null;
  if (!keyEntry) {
    keyEntry = await fetchBusinessJson(
      listUrl,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ name: config.planApiKeyName }),
      },
      "api key create"
    );
  }

  const apiKey = keyEntry?.apiKey?.trim();
  if (!apiKey) {
    throw new Error("Z.ai api_keys response is missing apiKey");
  }
  // Already a full "id.secret" key — nothing to derive.
  if (apiKey.includes(".")) {
    return { planApiKey: apiKey, businessToken };
  }

  // List entries mask the secret (*****abcd); a fresh create response may
  // carry the real one. Only trust an inline secret that upstream accepts.
  const inlineSecret = [keyEntry?.secretKey, keyEntry?.apiKeySecret, keyEntry?.secret]
    .find((value) => typeof value === "string" && value.trim() && !value.includes("*"))
    ?.trim();
  if (inlineSecret && (await isPlanKeyAccepted(config, `${apiKey}.${inlineSecret}`))) {
    console.log(`[glm-oauth] plan key via inline secret (len ${inlineSecret.length})`);
    return { planApiKey: `${apiKey}.${inlineSecret}`, businessToken };
  }

  // Copy endpoint shape has drifted upstream (live accounts have answered
  // 接口不存在 "interface does not exist" for the documented GET path), so
  // try the known variants in order and keep the first that yields a secret.
  const encodedKey = encodeURIComponent(apiKey);
  const attempts = [
    ["copy-get", `${listUrl}/copy/${encodedKey}`, { headers: authHeaders }],
    ["copy-post", `${listUrl}/copy/${encodedKey}`, { method: "POST", headers: authHeaders, body: "{}" }],
    ["copy-alt", `${listUrl}/${encodedKey}/copy`, { headers: authHeaders }],
    ["copy-query", `${listUrl}/copy?apiKey=${encodedKey}`, { headers: authHeaders }],
    ["copy-nov1", `${config.apiBaseUrl}/api/biz/organization/${location.organizationId}/projects/${location.projectId}/api_keys/copy/${encodedKey}`, { headers: authHeaders }],
    ["copy-bigmodel", `https://open.bigmodel.cn/api/biz/v1/organization/${location.organizationId}/projects/${location.projectId}/api_keys/copy/${encodedKey}`, { headers: authHeaders }],
    ["copy-flat", `${config.apiBaseUrl}/api/biz/v1/api_keys/copy/${encodedKey}`, { headers: authHeaders }],
  ];
  let lastError = null;
  for (const [label, url, options] of attempts) {
    try {
      const secret = await fetchBusinessJson(url, options, "api key copy");
      const secretKey = [secret?.secretKey, secret?.apiKeySecret, secret?.secret]
        .find((value) => typeof value === "string" && value.trim())
        ?.trim();
      if (secretKey && (await isPlanKeyAccepted(config, `${apiKey}.${secretKey}`))) {
        console.log(`[glm-oauth] plan key via ${label} (secret len ${secretKey.length})`);
        return { planApiKey: `${apiKey}.${secretKey}`, businessToken };
      }
      if (secretKey) {
        console.log(`[glm-oauth] ${label} secret rejected upstream, trying next variant`);
        lastError = new Error("Z.ai derived plan key was rejected upstream (401)");
        continue;
      }
      lastError = new Error("Z.ai api key copy response is missing secretKey");
    } catch (err) {
      console.log(`[glm-oauth] ${label} failed: ${err.message}`);
      lastError = err;
    }
  }
  // Copy endpoint absent for this account: mint a fresh key instead —
  // the create response may carry the real secret inline.
  try {
    const fresh = await fetchBusinessJson(
      listUrl,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ name: `9router-pro-${Date.now()}` }),
      },
      "api key create fresh"
    );
    const freshId = fresh?.apiKey?.trim();
    const freshSecret = [fresh?.secretKey, fresh?.apiKeySecret, fresh?.secret]
      .find((value) => typeof value === "string" && value.trim() && !value.includes("*"))
      ?.trim();
    console.log(
      `[glm-oauth] fresh key fields: id=${freshId ? freshId.length : 0} secret=${freshSecret ? freshSecret.length : 0}`
    );
    if (freshId && freshSecret && (await isPlanKeyAccepted(config, `${freshId}.${freshSecret}`))) {
      console.log("[glm-oauth] plan key via fresh create inline secret");
      return { planApiKey: `${freshId}.${freshSecret}`, businessToken };
    }
  } catch (err) {
    console.log(`[glm-oauth] fresh create failed: ${err.message}`);
  }

  // Start Plan accounts have no copyable coding-plan key; the ZCode JWT
  // itself is the credential the app sends as x-api-key (ExtremeRouter
  // zcode service). Use it when upstream accepts it.
  if (zcodeJwt && (await isPlanKeyAccepted(config, zcodeJwt))) {
    console.log("[glm-oauth] plan key via zcode JWT credential");
    return { planApiKey: zcodeJwt, businessToken };
  }
  throw lastError || new Error("Z.ai api key copy failed");
}

// POST {businessLoginUrl} {"token": <zai oauth token>} → { data: { access_token } }
async function exchangeBusinessToken(config, zaiAccessToken) {
  const payload = await fetchBusinessJson(
    config.businessLoginUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: zaiAccessToken }),
    },
    "Z.ai business login"
  );
  const token = payload?.access_token?.trim() || payload?.accessToken?.trim();
  if (!token) {
    throw new Error("Z.ai business login response is missing access_token");
  }
  return token;
}

// Business endpoints answer {code, msg, data}; code 0/200 (or absent) = success.
// data is returned directly (null when missing).
async function fetchBusinessJson(url, options, label) {
  const response = await fetch(url, options);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Z.ai ${label} request failed (HTTP ${response.status}): ${text.slice(0, 200)}`);
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`Z.ai ${label} response is not valid JSON`);
  }
  if (!isSuccessCode(payload?.code) || payload?.success === false) {
    throw new Error(`Z.ai ${label} failed: ${payload?.msg || `business error ${payload?.code}`}`);
  }
  return payload?.data ?? payload ?? null;
}

// Prefer the org named "默认机构"/"default" and the non-team project named
// "默认项目"/"default" (projectType "2" = team), falling back to the first entries.
function pickOrgAndProject(customerInfo) {
  const organizations = Array.isArray(customerInfo?.organizations)
    ? customerInfo.organizations
    : [];
  const personalOrgs = organizations
    .map((organization) => ({
      organization,
      projects: (organization?.projects || []).filter(
        (project) => String(project?.projectType ?? "").trim() !== "2"
      ),
    }))
    .filter(({ organization, projects }) =>
      Boolean(organization?.organizationId && projects.length)
    );
  if (!personalOrgs.length) return null;

  const org =
    personalOrgs.find(({ organization }) => organization?.isDefault) ||
    personalOrgs.find(({ organization }) => isDefaultName(organization.organizationName)) ||
    personalOrgs[0];
  const project =
    org.projects.find((item) => item?.isDefault) ||
    org.projects.find((item) => isDefaultName(item?.projectName)) ||
    org.projects[0];
  if (!org.organization?.organizationId || !project?.projectId) return null;
  return { organizationId: org.organization.organizationId, projectId: project.projectId };
}

function isDefaultName(name) {
  const normalized = String(name || "").trim().toLowerCase();
  return normalized.includes("默认机构") || normalized.includes("默认项目") || normalized === "default";
}

function isSuccessCode(code) {
  return code === undefined || code === null || code === 0 || code === 200 || code === "0" || code === "200";
}

// Absolute epoch (s or ms) → seconds from now; null when absent/invalid.
function relativeSeconds(expiresAt) {
  const raw = Number(expiresAt);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const ms = raw > 1e12 ? raw : raw * 1000;
  const seconds = Math.floor((ms - Date.now()) / 1000);
  return seconds > 0 ? seconds : null;
}

export default glm;

// A derived secret can look right and still be rejected (masked inline
// secret, drifted copy endpoint). Prove the assembled key against the
// coding endpoint before saving it; 429 still proves the key is accepted.
async function isPlanKeyAccepted(config, planApiKey) {
  try {
    const res = await fetch(`${config.apiBaseUrl}/api/anthropic/v1/messages`, {
      method: "POST",
      headers: {
        "x-api-key": planApiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "glm-4.7",
        max_tokens: 1,
        messages: [{ role: "user", content: "test" }],
      }),
    });
    return res.status !== 401 && res.status !== 403;
  } catch {
    return false;
  }
}
