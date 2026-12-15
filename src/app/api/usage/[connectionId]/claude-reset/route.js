// Ensure proxyFetch is loaded to patch globalThis.fetch
import "open-sse/index.js";
import { apiErrorBody } from "@/lib/apiError";

import { getProviderConnectionById, getSettings, updateProviderConnection } from "@/lib/localDb";
import { consumeClaudeResetGrant } from "open-sse/services/usage.js";
import { buildClearModelLocksUpdate } from "open-sse/services/accountFallback.js";
import { resolveConnectionProxyConfig, resolveEffectiveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { refreshAndUpdateCredentials } from "../route.js";

// Spend one free Claude "limit reset" grant (irreversible)
export async function POST(request, { params }) {
  try {
    const { connectionId } = await params;
    const { grantId } = await request.json().catch(() => ({}));

    let connection = await getProviderConnectionById(connectionId);
    if (!connection) return Response.json({ error: "Connection not found" }, { status: 404 });
    // opt46 (Q1): never refresh or spend a reset grant for a turned-off
    // connection — fail neutrally before any upstream call.
    if (connection.isActive === false || connection.isActive === 0) {
      return Response.json({ error: "Connection is turned off." }, { status: 400 });
    }
    if (connection.provider !== "claude" || connection.authType !== "oauth") {
      return Response.json({ error: "Limit reset is only available for Claude OAuth connections." }, { status: 400 });
    }

    // Provider-level proxy pool wins over the per-connection pool here too,
    // exactly as at inference time. Settings load is best-effort: without
    // it, only the per-connection pool applies.
    let providerOverride = {};
    try {
      const settings = await getSettings();
      providerOverride = (settings?.providerStrategies || {})[connection.provider] || {};
    } catch { /* settings unavailable — per-connection pool only */ }
    // The new helper may be absent under a partial mock; merely accessing
    // the binding throws there, so probe it inside try/catch. A real
    // resolution error from the helper itself still propagates.
    let resolveEffective = null;
    try { resolveEffective = resolveEffectiveConnectionProxyConfig; } catch { /* helper unavailable — per-connection pool only */ }
    const proxyConfig = resolveEffective
      ? await resolveEffective(connection.provider, connection.providerSpecificData, providerOverride)
      : await resolveConnectionProxyConfig(connection.providerSpecificData);
    const proxyOptions = {
      connectionProxyEnabled: proxyConfig.connectionProxyEnabled === true,
      connectionProxyUrl: proxyConfig.connectionProxyUrl || "",
      connectionNoProxy: proxyConfig.connectionNoProxy || "",
      vercelRelayUrl: proxyConfig.vercelRelayUrl || "",
      strictProxy: false,
    };

    ({ connection } = await refreshAndUpdateCredentials(connection, false, proxyOptions));
    const result = await consumeClaudeResetGrant(connection.accessToken, grantId, proxyOptions);

    if (result.ok) {
      try {
        // A consumed reset grant frees the Claude windows immediately; drop the
        // stored model locks so requests do not wait for the old reset deadline.
        await updateProviderConnection(connection.id, {
          testStatus: "active",
          ...buildClearModelLocksUpdate(connection),
        });
      } catch (error) {
        console.warn(`[Claude Reset] failed to clear local locks: ${error.message}`);
      }
      return Response.json(result);
    }
    const status = result.status >= 400 && result.status < 500 ? result.status : 409;
    return Response.json({ ...result, message: result.message || `Reset not applied: ${result.reason || result.result || "unknown"}` }, { status });
  } catch (error) {
    console.warn(`[Claude Reset] ${error.message}`);
    return Response.json(apiErrorBody(error, { code: "claude_reset_failed", message: "Failed to reset Claude usage" }), { status: 500 });
  }
}
