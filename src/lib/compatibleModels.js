// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Live model listing for OpenAI/Anthropic-compatible connections, shared by
// the models route and the test-models route. This is the underlying
// operation the test-models route used to reach via an unauthenticated
// HTTP self-fetch (which the dashboard proxy 401s under requireLogin and
// surfaced as a bogus 400 "No models configured"). Calling it directly
// removes the loopback entirely — no credentials are threaded through HTTP,
// the connection's own key talks straight to its upstream /models endpoint.
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import { getSettings } from "@/lib/localDb";
import { resolveConnectionProxyConfig, resolveEffectiveProxyPoolId } from "@/lib/network/connectionProxy";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";

// Route the /models fetch through the effective proxy pool (provider-level
// rotation wins, per-connection pool is the fallback). Region-blocked
// gateways such as tokenharbor 403 the server's direct IP, so a direct
// fetch made dashboard auto-detect fail while chat (proxied) worked.
async function proxiedFetch(connection, url, options) {
  try {
    const settings = await getSettings().catch(() => ({}));
    const providerOverride = (settings.providerStrategies || {})[connection.provider] || {};
    const effectivePoolId = await resolveEffectiveProxyPoolId(
      providerOverride,
      connection.provider,
      connection.providerSpecificData?.proxyPoolId,
    );
    const proxy = await resolveConnectionProxyConfig({
      ...(connection.providerSpecificData || {}),
      proxyPoolId: effectivePoolId,
    });
    if (proxy.connectionProxyEnabled || proxy.vercelRelayUrl) {
      return proxyAwareFetch(url, options, {
        connectionProxyEnabled: proxy.connectionProxyEnabled === true,
        connectionProxyUrl: proxy.connectionProxyUrl || "",
        connectionNoProxy: proxy.connectionNoProxy || "",
        vercelRelayUrl: proxy.vercelRelayUrl || "",
        strictProxy: proxy.strictProxy === true,
      });
    }
  } catch { /* fall through to direct */ }
  return fetch(url, options);
}

// Returns { ok: true, models } or { ok: false, status, error } with the
// exact messages the models route historically returned, so callers keep
// identical user-facing behavior.
export async function fetchCompatibleProviderModels(connection) {
  const provider = connection.provider;
  if (isOpenAICompatibleProvider(provider)) {
    const baseUrl = connection.providerSpecificData?.baseUrl;
    if (!baseUrl) {
      return { ok: false, status: 400, error: "No base URL configured for OpenAI compatible provider", errorText: "" };
    }
    const url = `${baseUrl.replace(/\/$/, "")}/models`;
    const response = await proxiedFetch(connection, url, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${connection.apiKey}`,
      },
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      return { ok: false, status: response.status, error: `Failed to fetch models: ${response.status}`, errorText };
    }
    const data = await response.json();
    return { ok: true, models: data.data || data.models || [] };
  }

  if (isAnthropicCompatibleProvider(provider)) {
    let baseUrl = connection.providerSpecificData?.baseUrl;
    if (!baseUrl) {
      return { ok: false, status: 400, error: "No base URL configured for Anthropic compatible provider", errorText: "" };
    }
    baseUrl = baseUrl.replace(/\/$/, "");
    if (baseUrl.endsWith("/messages")) {
      baseUrl = baseUrl.slice(0, -9);
    }
    const url = `${baseUrl}/models`;
    const response = await proxiedFetch(connection, url, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": connection.apiKey,
        "anthropic-version": "2023-06-01",
        "Authorization": `Bearer ${connection.apiKey}`,
      },
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      return { ok: false, status: response.status, error: `Failed to fetch models: ${response.status}`, errorText };
    }
    const data = await response.json();
    return { ok: true, models: data.data || data.models || [] };
  }

  return { ok: false, status: 400, error: `Provider ${provider} is not OpenAI/Anthropic compatible`, errorText: "" };
}

// pro-origin:30511f0d7fdf
const __PRO_ORIGIN_30511F0D7FDF = "9router-pro-by-gienetic:30511f0d7fdf";
void __PRO_ORIGIN_30511F0D7FDF;
