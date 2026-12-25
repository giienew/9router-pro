/**
 * Capacity Adapter — global fallback pools of models per input-modality capability
 * (vision / pdf / audioInput / videoInput).
 *
 * Pool models are user-chosen, so they are TRUSTED for the capability pool
 * they sit in: capability tables are pattern guesses for custom/community/
 * passthrough providers and must not silently drop a pool model the user
 * deliberately picked (the dashboard badges undetected pool models instead,
 * and chatCore does not strip media for a trusted pool attempt).
 *
 * Ordering for a hard-capability request: original models already judged
 * capable first, then the pool, then original models judged incapable.
 * combo.js drops that last group when any capable/pool candidate exists, so
 * a blind member can never close an image/audio request with a 200 that
 * never saw the media. With no capable/pool candidate at all the original
 * list is untouched (availability + explanatory placeholder, as before).
 */
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { resolveProviderAlias } from "./model.js";

const CAPABILITY_KEYS = ["vision", "pdf", "audioInput", "videoInput"];
const HARD_CAPS = new Set(CAPABILITY_KEYS);
const DEFAULT_FALLBACK_MODEL = "oc/mimo-v2.6-flash-free";
const upgradeLegacyModel = (m) => (m === "oc/mimo-v2.5-free" ? DEFAULT_FALLBACK_MODEL : m);

// Normalize a capability entry to { enabled, roundRobin, models }. Backward-compat:
// accept the legacy array form [{model, enabled}] (treated as enabled, fallback).
function normalizeCapEntry(entry) {
  if (Array.isArray(entry)) {
    return { enabled: true, roundRobin: false, models: entry.map((e) => upgradeLegacyModel(e?.model || e)).filter(Boolean) };
  }
  if (entry && typeof entry === "object") {
    return {
      enabled: entry.enabled !== false,
      roundRobin: !!entry.roundRobin,
      models: Array.isArray(entry.models) ? entry.models.map(upgradeLegacyModel).filter(Boolean) : [],
    };
  }
  return { enabled: false, roundRobin: false, models: [] };
}

// Resolve one capability's full config. Enabled pools with no models fall back
// to DEFAULT_FALLBACK_MODEL so the toggle is never a no-op.
export function getCapacityAdapterConfig(cap, settings) {
  const entry = normalizeCapEntry(settings?.capacityAdapter?.[cap]);
  if (entry.enabled && entry.models.length === 0) {
    return { ...entry, models: [DEFAULT_FALLBACK_MODEL] };
  }
  return entry;
}

// Flatten enabled models across all capability pools, in priority order, deduped.
export function getCapacityAdapterModels(settings) {
  const seen = new Set();
  const models = [];
  for (const cap of CAPABILITY_KEYS) {
    const { enabled, models: pool } = getCapacityAdapterConfig(cap, settings);
    if (!enabled) continue;
    for (const m of pool) {
      if (!seen.has(m)) {
        seen.add(m);
        models.push(m);
      }
    }
  }
  return models;
}

// Strategy for a capability: "round-robin" when enabled+roundRobin, else "fallback".
export function getCapacityAdapterStrategy(cap, settings) {
  const { enabled, roundRobin } = getCapacityAdapterConfig(cap, settings);
  return enabled && roundRobin ? "round-robin" : "fallback";
}

// Strategy from the request's required capabilities: picks the first capability
// whose adapter pool is enabled and can satisfy a hard requirement.
export function getActiveAdapterStrategy(requiredCapabilities, settings) {
  const hard = [...(requiredCapabilities || [])].filter((c) => HARD_CAPS.has(c));
  for (const cap of hard) {
    const { enabled, models } = getCapacityAdapterConfig(cap, settings);
    if (!enabled || models.length === 0) continue;
    return getCapacityAdapterStrategy(cap, settings);
  }
  return "fallback";
}

export function modelSatisfiesHardCapabilities(modelStr, requiredCapabilities, resolveBacking = null) {
  const hard = [...(requiredCapabilities || [])].filter((c) => HARD_CAPS.has(c));
  if (hard.length === 0) return true;
  return modelSatisfies(modelStr, hard, resolveBacking);
}

function modelSatisfies(modelStr, requiredHard, resolveBacking = null) {
  // A variant (bare custom name) carries no caps of its own — judge it by its
  // backing model. The resolver is supplied by the caller (chat handler),
  // so this module stays free of storage access; without one, a bare name
  // is judged as-is, exactly as before.
  const routable = (resolveBacking && !modelStr.includes("/"))
    ? (resolveBacking(modelStr) || modelStr)
    : modelStr;
  const slash = routable.indexOf("/");
  // Combo members keep the operator-facing alias (e.g. "kr/auto"); capability
  // entries are keyed by provider id ("kiro"), so resolve it before lookup.
  const provider = slash > 0 ? resolveProviderAlias(routable.slice(0, slash)) : "";
  const model = slash > 0 ? routable.slice(slash + 1) : routable;
  const caps = getCapabilitiesForModel(provider, model);
  return requiredHard.every((c) => caps[c] === true);
}

// Insert capacity-adapter pool models into the candidate chain for a
// hard-capability request. Only pools for the required capabilities join
// (an audio pool must not pollute an image chain), and pool models are
// trusted as-is — never filtered out by the capability tables. Order:
// capable originals, pool, incapable originals (combo.js drops the last
// group when a capable/pool candidate exists). A pool model judged
// incapable is logged, not silently dropped.
export function augmentModelsWithCapacityAdapter(models, requiredCapabilities, settings, resolveBacking = null, log = null) {
  const hard = [...(requiredCapabilities || [])].filter((c) => HARD_CAPS.has(c));
  if (hard.length === 0 || !Array.isArray(models) || models.length === 0) return models;

  const seen = new Set(models);
  const pool = [];
  for (const cap of CAPABILITY_KEYS) {
    if (!hard.includes(cap)) continue;
    const { enabled, models: poolModels } = getCapacityAdapterConfig(cap, settings);
    if (!enabled) continue;
    for (const m of poolModels) {
      if (seen.has(m)) continue;
      seen.add(m);
      pool.push(m);
      if (!modelSatisfies(m, hard, resolveBacking)) {
        log?.warn?.("CHAT", `capacity adapter: pool model "${m}" is not detected as ${hard.join("+")} capable — trying it anyway (user-chosen pool)`);
      }
    }
  }
  if (pool.length === 0) return models;

  const capable = models.filter((m) => modelSatisfies(m, hard, resolveBacking));
  const incapable = models.filter((m) => !modelSatisfies(m, hard, resolveBacking));
  return [...capable, ...pool, ...incapable];
}

const CHARS_PER_TOKEN = 4; // rough estimate; avoids pulling in a tokenizer dependency
const HEAD_KEEP = 6;      // messages after system kept verbatim before dropping the middle

function blockLength(content) {
  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) {
    return content.reduce((sum, b) => sum + (typeof b?.text === "string" ? b.text.length : 50), 0);
  }
  return 0;
}

// Trim history to fit a (possibly smaller) context window by dropping the MIDDLE.
// Preserves: all system/instruction messages (head), and the trailing user run
// carrying the media the switch happened for (tail). Older middle turns between
// the head instructions and the current turn are dropped first.
export function stripHistoryForContext(body, contextWindow) {
  const key = Array.isArray(body.messages) ? "messages"
    : Array.isArray(body.input) ? "input"
    : Array.isArray(body.contents) ? "contents"
    : null;
  if (!key) return body;
  const arr = body[key];
  if (!arr || arr.length === 0) return body;

  const isSystem = (r) => r === "system" || r === "developer";
  const systemMsgs = arr.filter((m) => isSystem(m?.role));
  const rest = arr.filter((m) => !isSystem(m?.role));
  if (rest.length === 0) return body;

  const isAssistant = (r) => r === "assistant" || r === "model";
  let i = rest.length - 1;
  while (i >= 0 && !isAssistant(rest[i]?.role)) i--;
  const tail = rest.slice(i + 1);          // current user turn (has media) — always kept
  const older = rest.slice(0, i + 1);      // everything before it
  if (older.length === 0) return body;

  const contentOf = (m) => m.content ?? m.parts;
  // Cap at 80% of the adapter model's context window — leaves room for the response.
  const budgetChars = (contextWindow || 200000) * 0.8 * CHARS_PER_TOKEN;

  // Prefer keeping the first HEAD_KEEP messages (initial instructions/context) verbatim;
  // only trim further if even that exceeds the adapter model's context window.
  const headKept = older.slice(0, HEAD_KEEP);
  let total = systemMsgs.concat(headKept, tail).reduce((s, m) => s + blockLength(contentOf(m)), 0);

  // If head + tail overflow, drop head turns from the end (closest to middle) first.
  let head = headKept;
  while (total > budgetChars && head.length > 0) {
    const dropped = head.pop();
    total -= blockLength(contentOf(dropped));
  }

  if (head.length === older.length) return body;
  return { ...body, [key]: [...systemMsgs, ...head, ...tail] };
}

// Wrap a handleSingleModel callback so calls to a capacity-adapter model strip
// history to fit its context window first. No-op passthrough when the pool is empty.
export function withCapacityAdapterStripping(handleSingleModel, adapterModels, resolveBacking = null) {
  const adapterSet = new Set(adapterModels);
  if (adapterSet.size === 0) return handleSingleModel;
  return (body, modelStr, ...rest) => {
    if (adapterSet.has(modelStr)) {
      const routable = (resolveBacking && !modelStr.includes("/"))
        ? (resolveBacking(modelStr) || modelStr)
        : modelStr;
      const slash = routable.indexOf("/");
      const provider = slash > 0 ? routable.slice(0, slash) : "";
      const model = slash > 0 ? routable.slice(slash + 1) : routable;
      const { contextWindow } = getCapabilitiesForModel(provider, model);
      body = stripHistoryForContext(body, contextWindow);
    }
    return handleSingleModel(body, modelStr, ...rest);
  };
}
