// 9Router Pro: attach existing custom provider nodes to built-in
// registry providers with the same base URL.
//
// When a lane graduates from a custom node to a built-in provider
// (freepi, tokenharbor, ...), the dashboard must show ONE card, not a
// built-in empty card plus the old custom card holding every key.
// This boot reconcile moves connections/custom models/disabled models/
// settings/combo + variant references from the custom node id to the
// built-in id, then deletes the node. Transactional and idempotent:
// a second boot finds no matching nodes and does nothing.
//
// Only ordinary API-key chat providers are targets. Community/noAuth,
// OAuth, web-cookie and media-only entries are never attach targets
// (Kryzen Team Free must stay untouched), and custom-embedding nodes
// are never moved onto a chat provider.
import REGISTRY from "open-sse/providers/registry/index.js";
import { normalizeBaseUrlForCompare } from "../providerBaseUrlDedupe.js";
import { parseJson, stringifyJson } from "./helpers/jsonCol.js";

function isAttachTarget(entry) {
  if (!entry || entry.community || entry.noAuth) return false;
  if (entry.category !== "apikey") return false;
  const authOk = entry.authType === "apikey"
    || (Array.isArray(entry.authModes) && entry.authModes.includes("apikey"));
  if (!authOk) return false;
  return typeof entry.transport?.baseUrl === "string" && entry.transport.baseUrl.length > 0;
}

export function buildAttachTargets(registry = REGISTRY) {
  const byNormalized = new Map();
  for (const entry of registry) {
    if (!isAttachTarget(entry)) continue;
    const normalized = normalizeBaseUrlForCompare(entry.transport.baseUrl);
    if (normalized && !byNormalized.has(normalized)) {
      byNormalized.set(normalized, {
        id: entry.id,
        alias: entry.alias || entry.id,
        format: entry.transport.format || "openai",
      });
    }
  }
  return byNormalized;
}

function rewriteModelRef(ref, rewrites) {
  if (typeof ref !== "string") return ref;
  const slash = ref.indexOf("/");
  if (slash <= 0) return ref;
  const head = ref.slice(0, slash);
  const target = rewrites.get(head);
  return target ? `${target}/${ref.slice(slash + 1)}` : ref;
}

export function canonicalizeCustomProviders(adapter, registry = REGISTRY) {
  const targets = buildAttachTargets(registry);
  const nodeRows = adapter.all(`SELECT * FROM providerNodes`);
  const moves = [];
  for (const row of nodeRows) {
    if (row.type !== "openai-compatible" && row.type !== "anthropic-compatible") continue;
    const data = parseJson(row.data, {});
    const normalized = normalizeBaseUrlForCompare(data.baseUrl);
    const target = normalized ? targets.get(normalized) : null;
    if (!target || target.id === row.id) continue;
    // Format must match the node's protocol: an Anthropic-format node
    // only attaches to a Claude-format provider, and an OpenAI-format
    // node never attaches to a Claude/Vertex/etc. transport that merely
    // shares the host (api.anthropic.com/v1 as an OpenAI-compatible node
    // would silently switch protocols and break every moved key).
    if (row.type === "anthropic-compatible" && target.format !== "claude") continue;
    if (row.type === "openai-compatible" && target.format !== "openai" && target.format !== "openai-responses") continue;
    moves.push({ nodeId: row.id, prefix: data.prefix || null, target });
  }
  if (!moves.length) return { moved: 0, connections: 0 };

  // Model-reference rewrites: node id and old prefix -> built-in alias.
  const rewrites = new Map();
  for (const move of moves) {
    rewrites.set(move.nodeId, move.target.alias);
    if (move.prefix && move.prefix !== move.target.alias) {
      rewrites.set(move.prefix, move.target.alias);
    }
  }

  let movedConnections = 0;
  adapter.transaction(() => {
    for (const move of moves) {
      const { nodeId, target } = move;

      // Connections: move provider, strip node-specific routing fields
      // (proxy fields are preserved untouched).
      const conns = adapter.all(
        `SELECT id, data FROM providerConnections WHERE provider = ?`, [nodeId],
      );
      for (const conn of conns) {
        const data = parseJson(conn.data, {});
        if (data.providerSpecificData && typeof data.providerSpecificData === "object") {
          const psd = { ...data.providerSpecificData };
          delete psd.baseUrl;
          delete psd.prefix;
          delete psd.nodeName;
          delete psd.apiType;
          data.providerSpecificData = psd;
        }
        adapter.run(
          `UPDATE providerConnections SET provider = ?, data = ? WHERE id = ?`,
          [target.id, stringifyJson(data), conn.id],
        );
        movedConnections += 1;
      }

      // Custom models: key {nodeId}|{model}|{type} -> {builtinId}|...
      // Escape LIKE wildcards: an imported/legacy node id containing
      // "_" or "%" must not match (and delete) another provider's rows.
      const customRows = adapter.all(
        `SELECT key, value FROM kv WHERE scope = 'customModels' AND key LIKE ? ESCAPE '\\'`,
        [`${nodeId.replace(/[%_\\]/g, "\\$&")}|%`],
      );
      for (const row of customRows) {
        const rest = row.key.slice(nodeId.length + 1);
        const newKey = `${target.id}|${rest}`;
        const value = parseJson(row.value, {});
        value.providerAlias = target.id;
        const existing = adapter.get(
          `SELECT key FROM kv WHERE scope = 'customModels' AND key = ?`, [newKey],
        );
        if (!existing) {
          adapter.run(
            `INSERT INTO kv(scope, key, value) VALUES('customModels', ?, ?)`,
            [newKey, stringifyJson(value)],
          );
        }
        adapter.run(`DELETE FROM kv WHERE scope = 'customModels' AND key = ?`, [row.key]);
      }

      // Disabled models: merge arrays under the built-in id.
      const disabledRow = adapter.get(
        `SELECT value FROM kv WHERE scope = 'disabledModels' AND key = ?`, [nodeId],
      );
      if (disabledRow) {
        const incoming = parseJson(disabledRow.value, []);
        const existingRow = adapter.get(
          `SELECT value FROM kv WHERE scope = 'disabledModels' AND key = ?`, [target.id],
        );
        const existing = existingRow ? parseJson(existingRow.value, []) : [];
        const merged = [...new Set([...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])])];
        adapter.run(
          `INSERT INTO kv(scope, key, value) VALUES('disabledModels', ?, ?)
           ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
          [target.id, stringifyJson(merged)],
        );
        adapter.run(`DELETE FROM kv WHERE scope = 'disabledModels' AND key = ?`, [nodeId]);
      }

      // Pricing rows keyed by provider id/alias.
      for (const oldKey of [nodeId, move.prefix].filter(Boolean)) {
        if (oldKey === target.id || oldKey === target.alias) continue;
        const pricingRow = adapter.get(
          `SELECT value FROM kv WHERE scope = 'pricing' AND key = ?`, [oldKey],
        );
        if (!pricingRow) continue;
        const existing = adapter.get(
          `SELECT key FROM kv WHERE scope = 'pricing' AND key = ?`, [target.id],
        );
        if (!existing) {
          adapter.run(
            `INSERT INTO kv(scope, key, value) VALUES('pricing', ?, ?)`,
            [target.id, pricingRow.value],
          );
        }
        adapter.run(`DELETE FROM kv WHERE scope = 'pricing' AND key = ?`, [oldKey]);
      }

      adapter.run(`DELETE FROM providerNodes WHERE id = ?`, [nodeId]);
    }

    // Settings maps keyed by provider id.
    const settingsRow = adapter.get(`SELECT data FROM settings WHERE id = 1`);
    if (settingsRow) {
      const settings = parseJson(settingsRow.data, {});
      let changed = false;
      for (const mapKey of ["providerStrategies", "providerThinking", "providerOverrides", "quotaVisibility"]) {
        const map = settings[mapKey];
        if (!map || typeof map !== "object") continue;
        for (const move of moves) {
          if (!(move.nodeId in map)) continue;
          if (!(move.target.id in map)) map[move.target.id] = map[move.nodeId];
          delete map[move.nodeId];
          changed = true;
        }
      }
      if (changed) {
        adapter.run(`UPDATE settings SET data = ? WHERE id = 1`, [stringifyJson(settings)]);
      }
    }

    // Combo members referencing the old node id / prefix.
    for (const combo of adapter.all(`SELECT id, models FROM combos`)) {
      const models = parseJson(combo.models, []);
      if (!Array.isArray(models)) continue;
      const next = models.map((m) => rewriteModelRef(m, rewrites));
      if (next.some((m, i) => m !== models[i])) {
        adapter.run(`UPDATE combos SET models = ? WHERE id = ?`, [stringifyJson(next), combo.id]);
      }
    }

    // Model aliases pointing at the old node.
    for (const row of adapter.all(`SELECT key, value FROM kv WHERE scope = 'modelAliases'`)) {
      const value = parseJson(row.value, null);
      const next = rewriteModelRef(value, rewrites);
      if (next !== value) {
        adapter.run(
          `UPDATE kv SET value = ? WHERE scope = 'modelAliases' AND key = ?`,
          [stringifyJson(next), row.key],
        );
      }
    }

    // Prompt variants: rewrite backing model only, never prompt content.
    const variantsRow = adapter.get(
      `SELECT value FROM kv WHERE scope = 'promptInjections' AND key = 'variants'`,
    );
    if (variantsRow) {
      const variants = parseJson(variantsRow.value, {});
      let changed = false;
      if (variants && typeof variants === "object") {
        for (const variant of Object.values(variants)) {
          if (variant && typeof variant.model === "string") {
            const next = rewriteModelRef(variant.model, rewrites);
            if (next !== variant.model) { variant.model = next; changed = true; }
          }
        }
      }
      if (changed) {
        adapter.run(
          `UPDATE kv SET value = ? WHERE scope = 'promptInjections' AND key = 'variants'`,
          [stringifyJson(variants)],
        );
      }
    }
  });

  return { moved: moves.length, connections: movedConnections };
}
