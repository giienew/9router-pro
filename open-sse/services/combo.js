/**
 * Shared combo (model combo) handling with fallback support
 */

import { checkFallbackError, formatRetryAfter } from "./accountFallback.js";
import { classifyClaudeError } from "../utils/claudeCloaking.js";
import { unavailableResponse } from "../utils/error.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { parseModel, resolveProviderAlias } from "./model.js";
import { extractTextContent } from "../translator/formats/gemini.js";
import { peekStreamForContent, reconstructStream, isNoRetryFinish, isErrorBannerText } from "./emptyFailover.js";
import { SSE_HEADERS, SSE_DONE } from "../utils/sseConstants.js";
import { COMBO_FIRST_RESPONSE_TIMEOUT_MS, COMBO_FIRST_RESPONSE_GRACE_MS, COMBO_ATTEMPT_TIMEOUT_MS } from "../config/runtimeConfig.js";
import {
  getStickyComboModel,
  setStickyComboModel,
  clearStickyComboSession,
  orderModelsByChoice,
} from "./systemoneRouter.js";

// First-response grace: after a combo member stalls past its fetch budget,
// exclude it from this combo for this long, then let it rejoin on its own.
// Stops a slow member from burning the full timeout on every request
// ("pending terus"). Single-process map, like the sticky/rate-limit state.
const firstResponseGrace = new Map();
function graceKey(comboName, modelStr) {
  return `${comboName}\0${modelStr}`;
}
function graceUntilFor(comboName, modelStr, now = Date.now()) {
  const until = firstResponseGrace.get(graceKey(comboName, modelStr));
  return until && now < until ? until : null;
}
function setFirstResponseGrace(comboName, modelStr, graceMs, now = Date.now()) {
  if (firstResponseGrace.size > 1000) {
    for (const [k, until] of firstResponseGrace) {
      if (now >= until) firstResponseGrace.delete(k);
    }
  }
  firstResponseGrace.set(graceKey(comboName, modelStr), now + graceMs);
}
function clearFirstResponseGrace(comboName, modelStr) {
  firstResponseGrace.delete(graceKey(comboName, modelStr));
}

// Test seam: reset all first-response grace state.
export function __resetFirstResponseGrace() {
  firstResponseGrace.clear();
}

// Normalize a failed member's retry hint to an ISO timestamp, or null.
// The member's own `retry-after` header wins (delta-seconds or HTTP-date —
// that is what unavailableResponse and upstream 429s actually send; the
// JSON body rarely carries retryAfter). Invalid, past, or absurd values
// are dropped instead of flowing into Date math as NaN, which used to
// surface to clients as `retry-after: NaN` / "reset after NaNs".
const RETRY_AFTER_MAX_SEC = 30 * 24 * 3600;
export function parseMemberRetryAfter(result, errorBody, now = Date.now()) {
  const candidates = [
    result?.headers?.get?.("retry-after"),
    errorBody?.retryAfter,
  ];
  for (const raw of candidates) {
    if (raw == null || raw === "") continue;
    const text = String(raw).trim();
    if (/^\d+(\.\d+)?$/.test(text)) {
      const sec = Math.min(parseFloat(text), RETRY_AFTER_MAX_SEC);
      if (sec > 0) return new Date(now + sec * 1000).toISOString();
      continue;
    }
    const at = Date.parse(text);
    if (Number.isFinite(at) && at > now) {
      return new Date(Math.min(at, now + RETRY_AFTER_MAX_SEC * 1000)).toISOString();
    }
  }
  return null;
}

// Peek a 2xx combo response for real content. Returns null for non-SSE responses (leave
// them untouched). For SSE, returns { outcome: "content"|"empty", finishReason, response }
// where `response` is a faithful replay of the original stream (head buffer + live reader).
async function peekComboResponse(result, log) {
  const ct = (result.headers.get("content-type") || "").toLowerCase();
  if (!result.body || !ct.includes("text/event-stream")) return null;
  const peeked = await peekStreamForContent(result.body);
  const response = new Response(reconstructStream(peeked.head, peeked.reader, peeked.pendingRead), {
    status: result.status,
    statusText: result.statusText,
    headers: result.headers,
  });
  return { outcome: peeked.outcome, finishReason: peeked.finishReason, timedOut: peeked.timedOut, response };
}

// Hard capabilities = input modalities; missing one drops request data (e.g. image
// stripped). Must be prioritized. Soft (e.g. search) only degrades a feature.
const HARD_CAPS = new Set(["vision", "pdf", "audioInput", "videoInput"]);

// Prefixes used when flattening tool turns into plain prose for panel models.
const TOOL_CALL_PREFIX = "[Called tools: ";
const TOOL_RESULT_PREFIX = "[Tool result: ";

// Flatten tool turns into prose so panel models keep the context but can't loop
// on tools: drop the request's tools, turn tool/function results into assistant
// text, and inline assistant tool_calls names instead of the structured field.
function flattenToolHistory(messages) {
  return messages
    .filter((msg) => msg)
    .map((msg) => {
      if (msg.role === "tool" || msg.role === "function") {
        return { role: "assistant", content: `${TOOL_RESULT_PREFIX}${extractTextContent(msg.content) || String(msg.content ?? "")}]` };
      }
      if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
        const { tool_calls, ...rest } = msg;
        const names = tool_calls.map((c) => c?.function?.name || c?.name || "tool").join(", ");
        const base = extractTextContent(rest.content) || (typeof rest.content === "string" ? rest.content : "");
        return { ...rest, content: `${base}${base ? "\n" : ""}${TOOL_CALL_PREFIX}${names}]` };
      }
      if (Array.isArray(msg.content)) {
        const hasToolUse = msg.content.some((c) => c.type === "tool_use");
        const hasToolResult = msg.content.some((c) => c.type === "tool_result");
        if (hasToolUse || hasToolResult) {
          const textParts = [];
          const toolNames = [];
          const toolResults = [];
          for (const block of msg.content) {
            if (block.type === "text" && block.text) textParts.push(block.text);
            if (block.type === "tool_use") toolNames.push(block.name || "tool");
            if (block.type === "tool_result") toolResults.push(extractTextContent(block.content) || String(block.content ?? ""));
          }
          const { ...rest } = msg;
          let newContent = textParts.join("\n");
          if (toolNames.length > 0) {
            newContent = `${newContent}${newContent ? "\n" : ""}${TOOL_CALL_PREFIX}${toolNames.join(", ")}]`;
          }
          if (toolResults.length > 0) {
            newContent = `${newContent}${newContent ? "\n" : ""}${TOOL_RESULT_PREFIX}${toolResults.join("\n")}]`;
          }
          return { ...rest, content: newContent };
        }
      }
      return msg;
    });
}

// Reorder combo models by capability fit. Stable; never drops a model
// (handleComboChat decides dropping). Tier 0: satisfies all hard + all soft.
// Tier 1: all hard only — including capacity-adapter pool models trusted
// by the user for this capability (caps tables are guesses for custom/
// community providers), so pool order the user set is preserved instead of
// a judged-capable pool model jumping the queue. Tier 3: rest (incapable).
// `options.trustedModels` = adapter pool models in this chain;
// `options.resolveBacking` judges variant members by their backing model,
// same as capacityAdapter does — without it a variant member was judged by
// its bare name here while the adapter judged its backing, inconsistently.
export function reorderByCapabilities(models, required, options = {}) {
  if (!required || required.size === 0 || !Array.isArray(models) || models.length <= 1) return models;
  const hard = [...required].filter((c) => HARD_CAPS.has(c));
  const soft = [...required].filter((c) => !HARD_CAPS.has(c));
  const trusted = new Set(options.trustedModels || []);
  const resolveBacking = options.resolveBacking || null;

  const tierOf = (m) => {
    const routable = (resolveBacking && typeof m === "string" && !m.includes("/"))
      ? (resolveBacking(m) || m)
      : m;
    const slash = typeof routable === "string" ? routable.indexOf("/") : -1;
    const provider = slash > 0 ? resolveProviderAlias(routable.slice(0, slash)) : "";
    const model = slash > 0 ? routable.slice(slash + 1) : routable;
    const caps = getCapabilitiesForModel(provider, model);
    const hardOk = hard.every((c) => caps[c] === true) || trusted.has(m);
    if (!hardOk) return 3;
    return soft.every((c) => caps[c] === true) ? 0 : 1;
  };

  // Stable sort by tier (Array.prototype.sort is stable in modern engines).
  return models
    .map((m, i) => ({ m, i, t: tierOf(m) }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.m);
}

/**
 * Track rotation state per combo (for round-robin strategy)
 * @type {Map<string, { index: number, consecutiveUseCount: number }>}
 *
 * Single-process assumption: this state lives here per process, like the
 * sticky/rate-limit/proxy rotation state elsewhere. Under multi-process
 * deployments rotation diverges per process and restarts reset it; the
 * live deploy is single-process, so that is the documented contract.
 */
const comboRotationState = new Map();

// Trailing run of items after the last assistant/model turn = the current user
// turn. It may span several messages (e.g. text + image split across blocks),
// so we return all of them. History media (older turns) must not pin the combo
// to a vision model — those get stripped + placeholdered downstream instead.
function trailingUserItems(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return [];
  const isAssistant = (r) => r === "assistant" || r === "model";
  let i = arr.length - 1;
  while (i >= 0 && !isAssistant(arr[i]?.role)) i--;
  return arr.slice(i + 1);
}

// Detect which capabilities a request needs. Modalities (vision/pdf) are scanned
// only on the current user turn; "search" is request-wide (lives in tools).
// Returns a Set of: "vision" | "pdf" | "search".
export function detectRequiredCapabilities(body) {
  const required = new Set();
  if (!body || typeof body !== "object") return required;

  const addByMime = (mime) => {
    if (typeof mime !== "string") return;
    if (mime.startsWith("image/")) required.add("vision");
    else if (mime === "application/pdf") required.add("pdf");
    else if (mime.startsWith("audio/")) required.add("audioInput");
    else if (mime.startsWith("video/")) required.add("videoInput");
  };

  const scanBlock = (b) => {
    if (!b || typeof b !== "object") return;
    const t = b.type;
    if (t === "image_url" || t === "image" || t === "input_image") required.add("vision");
    if (t === "input_audio" || t === "audio_url" || t === "audio") required.add("audioInput");
    if (t === "input_video" || t === "video_url" || t === "video") required.add("videoInput");
    if (t === "file" || t === "document" || t === "input_file") {
      // Infer modality from embedded mime when available; fall back to pdf for generic files.
      let fmime = null;
      if (b.input_audio?.format) fmime = `audio/${b.input_audio.format}`;
      else if (b.file?.file_data) fmime = String(b.file.file_data).match(/^data:([^;,]+)/)?.[1];
      else if (b.source?.media_type) fmime = b.source.media_type;
      else if (b.source?.data) fmime = String(b.source.data).match(/^data:([^;,]+)/)?.[1];
      if (fmime) addByMime(fmime);
      else required.add("pdf");
    }
    // gemini parts: inlineData/fileData carry a mime
    addByMime(b.inlineData?.mimeType || b.fileData?.mimeType);
    // Media nested in a tool result (Claude tool_result content blocks,
    // OpenAI tool message content) is still media the model must read.
    if (Array.isArray(b.content)) for (const inner of b.content) scanBlock(inner);
  };

  const scanContent = (content) => {
    if (Array.isArray(content)) for (const b of content) scanBlock(b);
  };

  const scanMessage = (m) => {
    if (!m || typeof m !== "object") return;

    // Ollama / Hermes images array (strings or objects)
    if (Array.isArray(m.images) && m.images.length > 0) {
      required.add("vision");
    }

    // Vercel AI SDK / Hermes attachments / experimental_attachments
    const attachments = m.experimental_attachments || m.attachments;
    if (Array.isArray(attachments)) {
      for (const att of attachments) {
        if (!att) continue;
        const mime = att.contentType || att.mediaType || (typeof att.url === "string" && att.url.match(/^data:([^;,]+)/)?.[1]);
        if (mime) addByMime(mime);
        else if (att.url || att.data) required.add("vision");
      }
    }

    // Direct message-level modality properties
    if (m.image_url || m.image) required.add("vision");
    if (m.audio_url || m.audio) required.add("audioInput");

    // Scan array content blocks
    scanContent(m.content);

    // Scan string content for embedded data URIs
    if (typeof m.content === "string") {
      if (m.content.includes("data:image/")) required.add("vision");
      else if (m.content.includes("data:audio/")) required.add("audioInput");
      else if (m.content.includes("data:application/pdf")) required.add("pdf");
    }
  };

  // Modalities: current user turn only (trailing user run across each known shape).
  for (const m of trailingUserItems(body.messages)) scanMessage(m);              // openai / claude / hermes / ollama
  for (const it of trailingUserItems(body.input)) scanContent(it.content);       // responses
  const contents = body.contents || body.request?.contents;                      // gemini / antigravity
  for (const c of trailingUserItems(contents)) scanContent(c.parts);

  // search: a request carrying web-search/fetch tools needs a search-capable
  // model first (caps carry `search` from vendor docs for Claude 4.x+,
  // GPT-5.x/4o, Gemini, etc.). Tool shapes vary: OpenAI hosted tools
  // (type "web_search"), Claude versioned tools ("web_search_20260222"),
  // and plain function tools named web_search/web_fetch.
  const tools = Array.isArray(body.tools) ? body.tools : [];
  for (const t of tools) {
    if (!t || typeof t !== "object") continue;
    const type = String(t.type || "");
    const name = String(t.function?.name || t.name || "");
    if (
      type.includes("web_search") || type.includes("web_fetch") ||
      name.includes("web_search") || name.includes("web_fetch")
    ) {
      required.add("search");
      break;
    }
  }

  return required;
}

function normalizeStickyLimit(stickyLimit) {
  const parsed = Number.parseInt(stickyLimit, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function rotateModelsFromIndex(models, currentIndex) {
  const rotatedModels = [...models];
  for (let i = 0; i < currentIndex; i++) {
    const moved = rotatedModels.shift();
    rotatedModels.push(moved);
  }
  return rotatedModels;
}

/**
 * Get rotated model list based on strategy
 * @param {string[]} models - Array of model strings
 * @param {string} comboName - Name of the combo
 * @param {string} strategy - "fallback" or "round-robin"
 * @param {number|string} [stickyLimit=1] - Requests per combo model before switching
 * @returns {string[]} Rotated models array
 */
export function getRotatedModels(models, comboName, strategy, stickyLimit = 1) {
  if (!models || models.length <= 1 || strategy !== "round-robin") {
    return models;
  }

  const rotationKey = comboName || "__default__";
  const normalizedStickyLimit = normalizeStickyLimit(stickyLimit);
  const existingState = comboRotationState.get(rotationKey);
  const state = typeof existingState === "number"
    ? { index: existingState, consecutiveUseCount: 0 }
    : (existingState || { index: 0, consecutiveUseCount: 0 });

  const currentIndex = state.index % models.length;
  const rotatedModels = rotateModelsFromIndex(models, currentIndex);
  const nextUseCount = state.consecutiveUseCount + 1;

  if (nextUseCount >= normalizedStickyLimit) {
    comboRotationState.set(rotationKey, {
      index: (currentIndex + 1) % models.length,
      consecutiveUseCount: 0,
    });
  } else {
    comboRotationState.set(rotationKey, {
      index: currentIndex,
      consecutiveUseCount: nextUseCount,
    });
  }

  return rotatedModels;
}

/**
 * Reset in-memory rotation state when combo/settings change
 * @param {string} [comboName] - Combo name to reset; omit to clear all
 */
export function resetComboRotation(comboName) {
  if (comboName) {
    comboRotationState.delete(comboName);
    clearStickyComboSession(comboName);
  } else {
    comboRotationState.clear();
    clearStickyComboSession();
  }
}

/**
 * Get combo models from combos data
 * @param {string} modelStr - Model string to check
 * @param {Array|Object} combosData - Array of combos or object with combos
 * @returns {string[]|null} Array of models or null if not a combo
 */
export function getComboModelsFromData(modelStr, combosData) {
  // Don't check if it's in provider/model format
  if (modelStr.includes("/")) return null;
  
  // Handle both array and object formats
  const combos = Array.isArray(combosData) ? combosData : (combosData?.combos || []);
  
  const combo = combos.find(c => c.name === modelStr);
  if (combo && combo.models && combo.models.length > 0) {
    return combo.models;
  }
  return null;
}

/**
 * Detect whether a 2xx JSON response contains zero usable content
 * (e.g. empty assistant message with in_progress/incomplete)
 * so combo fallback can continue to the next model.
 */
export function isZeroContentResponse(data) {
  if (!data || typeof data !== "object") return false;

  // OpenAI chat format
  if (Array.isArray(data.choices)) {
    if (data.choices.length === 0) return true;
    const choice = data.choices[0];
    if (!choice) return true;

    const msg = choice.message || choice.delta;
    const content = msg?.content;
    const hasContent = typeof content === "string" ? content.trim().length > 0 : (Array.isArray(content) && content.length > 0);
    const hasToolCalls = (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) || Boolean(msg?.function_call);
    const hasReasoning = typeof msg?.reasoning_content === "string" ? msg.reasoning_content.trim().length > 0 : false;

    const finish = choice.finish_reason;
    const isNormalFinish = finish === "stop" || finish === "length" || finish === "tool_calls" || finish === "function_call";

    if (!hasContent && !hasToolCalls && !hasReasoning && (!isNormalFinish || finish === "in_progress" || finish === "incomplete")) {
      return true;
    }

    // Banner-only text (e.g. an upstream error reported as a 200 with
    // fault-shaped content) counts as zero content so combo falls through.
    if (hasContent && !hasToolCalls && typeof content === "string" && isErrorBannerText(content)) {
      return true;
    }
  }

  // Anthropic messages format
  if (Array.isArray(data.content)) {
    const hasContent = data.content.some((c) => (c.type === "text" && c.text?.trim().length > 0) || c.type === "tool_use");
    const stopReason = data.stop_reason;
    if (!hasContent && (!stopReason || stopReason === "in_progress" || stopReason === "incomplete")) {
      return true;
    }
    // Banner-only text (no tool use) counts as zero content so combo falls through.
    if (hasContent && !data.content.some((c) => c.type === "tool_use")) {
      const text = data.content.filter((c) => c.type === "text").map((c) => c.text || "").join("");
      if (typeof text === "string" && isErrorBannerText(text)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Handle combo chat with fallback
 * @param {Object} options
 * @param {Object} options.body - Request body
 * @param {string[]} options.models - Array of model strings to try
 * @param {Function} options.handleSingleModel - Function to handle single model: (body, modelStr) => Promise<Response>
 * @param {Object} options.log - Logger object
 * @param {string} [options.comboName] - Name of the combo (for round-robin tracking)
 * @param {string} [options.comboStrategy] - Strategy: "fallback", "round-robin", or "smart"
 * @param {number|string} [options.comboStickyLimit=1] - Requests per combo model before switching
 * @param {boolean} [options.autoSwitch=true] - Capability auto-switching
 * @param {string|null} [options.sessionId=null] - Client session identifier for prompt cache retention
 * @param {string} [options.smartPolicy="smart"] - Policy: "smart" (adaptive ≥80%), "strict" (lock 1st model), "per-turn", or "custom"
 * @param {boolean} [options.sessionSticky=true] - Keep chosen model across session requests to retain prompt cache
 * @param {number} [options.confidenceThreshold=0.8] - Minimum confidence required for model switch (0-1)
 * @param {Function|null} [options.resolveSmartChoice=null] - Smart router resolver callback: (body, models) => Promise<{ choice, probabilities, confidence } | null>
 * @param {number} [options.firstResponseTimeoutMs=COMBO_FIRST_RESPONSE_TIMEOUT_MS] - Streaming-only
 *   fetch budget per member: headers past this abort the attempt and the combo tries the next
 *   member, instead of stalling until the client gives up. 0 disables.
 * @param {number} [options.firstResponseGraceMs=COMBO_FIRST_RESPONSE_GRACE_MS] - After a
 *   member times out on first response, exclude it from this combo for this long, then let
 *   it rejoin. Only multi-member named combos grace. 0 disables.
 * @returns {Promise<Response>}
 */
export async function handleComboChat({
  body,
  models,
  handleSingleModel,
  log,
  comboName,
  comboStrategy,
  comboStickyLimit = 1,
  autoSwitch = true,
  sessionId = null,
  smartPolicy = "smart",
  sessionSticky = true,
  confidenceThreshold = 0.8,
  resolveSmartChoice = null,
  firstResponseTimeoutMs = COMBO_FIRST_RESPONSE_TIMEOUT_MS,
  firstResponseGraceMs = COMBO_FIRST_RESPONSE_GRACE_MS,
  // C-2: the caller's (client request) abort signal. Merged with each
  // attempt's own first-response timer below, so a client disconnect
  // aborts the in-flight member fetch at once instead of burning the
  // whole combo for a caller that is already gone. Callers that pass
  // nothing keep the previous behavior exactly.
  signal = null,
  // Capacity-adapter pool models in this chain, trusted for the request's
  // hard capabilities even when the caps tables judge them incapable
  // (custom/community/passthrough providers). `resolveBacking` judges
  // variant members by their backing model, as the adapter does.
  capabilityTrustedModels = [],
  resolveBacking = null,
}) {
  let rotatedModels = models;
  let activeStickyModel = null;

  if (comboStrategy === "smart") {
    const policy = (typeof smartPolicy === "string" ? smartPolicy : "smart").toLowerCase();
    const isPerTurn = policy === "per-turn" || sessionSticky === false;
    const isStrict = policy === "strict";

    let switchThreshold = 0.8;
    if (policy === "custom") {
      const custom = Number(confidenceThreshold);
      if (Number.isFinite(custom) && custom > 0) switchThreshold = custom;
    } else if (policy === "smart-switch-70") switchThreshold = 0.7;
    else if (policy === "smart-switch-90") switchThreshold = 0.9;
    else if (policy.startsWith("smart-switch") || policy === "smart") {
      const custom = Number(confidenceThreshold);
      if (Number.isFinite(custom) && custom > 0) switchThreshold = custom;
    }

    if (!isPerTurn && sessionId) {
      activeStickyModel = getStickyComboModel(comboName, sessionId, models);
    }

    if (activeStickyModel) {
      if (isStrict) {
        // Strict Lock: re-use sticky model without invoking System One (0ms, 0 extra tokens)
        rotatedModels = [activeStickyModel, ...models.filter((m) => m !== activeStickyModel)];
        log.info("COMBO", `smart-router [strict] locked session "${sessionId}" → ${activeStickyModel}`);
      } else if (typeof resolveSmartChoice === "function") {
        // Smart Switch (Adaptive): check if the user's task drastically shifted
        try {
          const smartResult = await resolveSmartChoice(body, models);
          const newChoice = smartResult?.choice;
          const conf = typeof smartResult?.confidence === "number" ? smartResult.confidence : null;

          if (newChoice && newChoice !== activeStickyModel && models.includes(newChoice) && conf !== null && conf >= switchThreshold) {
            // Task changed with high confidence: switch model and update session
            rotatedModels = orderModelsByChoice(models, smartResult);
            log.info("COMBO", `smart-router [smart-switch] task changed → switched from ${activeStickyModel} to ${newChoice} (confidence: ${conf} >= ${switchThreshold})`);
            if (sessionId) {
              setStickyComboModel(comboName, sessionId, newChoice);
              activeStickyModel = newChoice;
            }
          } else {
            // Stay on current model to preserve warm prompt cache
            rotatedModels = [activeStickyModel, ...models.filter((m) => m !== activeStickyModel)];
            log.info("COMBO", `smart-router [smart-switch] retained prompt cache model "${activeStickyModel}"`);
          }
        } catch (err) {
          // Fail open to active sticky model
          rotatedModels = [activeStickyModel, ...models.filter((m) => m !== activeStickyModel)];
          log.warn("COMBO", `smart-router error, retained model "${activeStickyModel}"`, { error: err?.message || String(err) });
        }
      } else {
        rotatedModels = [activeStickyModel, ...models.filter((m) => m !== activeStickyModel)];
      }
    } else if (typeof resolveSmartChoice === "function") {
      // Turn 1 or per-turn: evaluate System One to select initial model
      try {
        const smartResult = await resolveSmartChoice(body, models);
        const conf = typeof smartResult?.confidence === "number" ? smartResult.confidence : null;

        if (smartResult?.choice && models.includes(smartResult.choice)) {
          if (switchThreshold > 0 && conf !== null && conf < switchThreshold) {
            log.info("COMBO", `smart-router confidence (${conf}) below threshold (${switchThreshold}), fallback to order: [${models.join(", ")}]`);
          } else {
            rotatedModels = orderModelsByChoice(models, smartResult);
            log.info("COMBO", `smart-router selected ${smartResult.choice} (confidence: ${conf ?? "N/A"})`);
            if (!isPerTurn && sessionId) {
              setStickyComboModel(comboName, sessionId, smartResult.choice);
              activeStickyModel = smartResult.choice;
            }
          }
        } else {
          log.info("COMBO", `smart-router no decision, fallback to order: [${models.join(", ")}]`);
        }
      } catch (err) {
        log.warn("COMBO", `smart-router error, fallback to order: [${models.join(", ")}]`, { error: err?.message || String(err) });
      }
    }
  } else {
    // Apply rotation strategy if enabled
    rotatedModels = getRotatedModels(models, comboName, comboStrategy, comboStickyLimit);
  }

  // Auto-switch: float models that satisfy the request's required capabilities to the front.
  if (autoSwitch) {
    const required = detectRequiredCapabilities(body);
    if (required.size > 0) {
      const reordered = reorderByCapabilities(rotatedModels, required, {
        trustedModels: capabilityTrustedModels,
        resolveBacking,
      });
      if (reordered[0] !== rotatedModels[0]) {
        log.info("COMBO", `auto-switch for [${[...required].join(",")}] → ${reordered[0]}`);
      }
      rotatedModels = reordered;

      // Hard-capability request (image/audio/pdf/video in the current
      // turn): a member judged incapable would strip the media and could
      // close the request with a blind 200 that never saw it. When any
      // capable or trusted pool candidate exists, incapable members do
      // not run at all — if every candidate fails, the caller gets that
      // failure, not a pretend answer. With no candidate at all the list
      // is untouched (availability + explanatory placeholder).
      const hard = [...required].filter((c) => HARD_CAPS.has(c));
      if (hard.length > 0) {
        const trusted = new Set(capabilityTrustedModels || []);
        const isCandidate = (m) => {
          if (trusted.has(m)) return true;
          const routable = (resolveBacking && typeof m === "string" && !m.includes("/"))
            ? (resolveBacking(m) || m)
            : m;
          const slash = typeof routable === "string" ? routable.indexOf("/") : -1;
          const provider = slash > 0 ? resolveProviderAlias(routable.slice(0, slash)) : "";
          const model = slash > 0 ? routable.slice(slash + 1) : routable;
          const caps = getCapabilitiesForModel(provider, model);
          return hard.every((c) => caps[c] === true);
        };
        const candidates = rotatedModels.filter(isCandidate);
        if (candidates.length > 0 && candidates.length < rotatedModels.length) {
          const dropped = rotatedModels.filter((m) => !isCandidate(m));
          log.info("COMBO", `hard-capability [${hard.join(",")}]: skipping incapable member(s) [${dropped.join(", ")}] — capable/pool candidates [${candidates.join(", ")}]`);
          rotatedModels = candidates;
        }
      }
    }
  }
  
  let lastError = null;
  let earliestRetryAfter = null;
  let lastStatus = null;
  let requestScopedResult = null;
  // First-response grace applies only when there is a fallback to prefer:
  // a named combo with more than one member. A lone member has nothing to
  // fall over to, so timing it out must not also park it.
  const graceApplies =
    Number.isFinite(firstResponseGraceMs) && firstResponseGraceMs > 0 &&
    Boolean(comboName) && rotatedModels.length > 1;
  let triedAny = false;
  let skippedGrace = false;

  for (let i = 0; i < rotatedModels.length; i++) {
    const modelStr = rotatedModels[i];
    // A member that stalled recently is skipped outright — no 60s burn
    // per request — until its grace expires and it rejoins on its own.
    if (graceApplies && graceUntilFor(comboName, modelStr)) {
      log.info("COMBO", `skipping ${modelStr} — first-response grace until ${new Date(graceUntilFor(comboName, modelStr)).toISOString()}`);
      skippedGrace = true;
      continue;
    }
    log.info("COMBO", `trying model ${i + 1} of ${rotatedModels.length}: ${modelStr}`);

    // First-response failover (streaming combos only): one member's fetch
    // must not stall the whole combo past this budget. The timer aborts
    // only this attempt's fetch signal — the client signal is untouched,
    // and the member is NOT marked unavailable (slow is not dead). The
    // timer is cleared the moment the fetch settles; it never bounds a
    // flowing stream or a non-streaming generation.
    const hasFallbackLeft = i < rotatedModels.length - 1;
    const attemptBudgetMs = body?.stream
      ? firstResponseTimeoutMs
      : (hasFallbackLeft ? COMBO_ATTEMPT_TIMEOUT_MS : 0);
    const attemptTimed = Number.isFinite(attemptBudgetMs) && attemptBudgetMs > 0;
    const attemptController = attemptTimed ? new AbortController() : null;
    const attemptTimer = attemptTimed ? setTimeout(() => attemptController.abort(), attemptBudgetMs) : null;
    // C-2: compose the caller signal with the attempt timer. The 499 /
    // AbortError branches below keep distinguishing them via
    // attemptController.signal.aborted (timer) vs the merged signal
    // aborting from the caller side (disconnect → hand back 499 at once).
    const attemptSignal = attemptController && signal
      ? AbortSignal.any([signal, attemptController.signal])
      : (attemptController?.signal || signal || null);

    try {
      let result;
      try {
        triedAny = true;
        result = await handleSingleModel(body, modelStr, attemptSignal);
      } finally {
        if (attemptTimer) clearTimeout(attemptTimer);
      }
      
      // Success (2xx). A 2xx is necessary but NOT sufficient: Gemini aborts (e.g.
      // MALFORMED_FUNCTION_CALL) still return 200 and stream empty content, which would
      // otherwise be delivered as a successful empty answer with no failover.
      // Peek the stream for real content before committing to this candidate.
      if (result.ok) {
        let peeked = null;
        try {
          peeked = await peekComboResponse(result, log);
        } catch (peekErr) {
          // peekStreamForContent is written not to throw; if reconstruction/Response
          // construction ever does, result.body is already locked by getReader() and can no
          // longer be streamed. Returning `result` would hand the client a locked, unreadable
          // body. Degrade to a clean, valid (empty) SSE stream instead.
          log.warn("COMBO", `empty-peek error on ${modelStr}, returning empty SSE: ${peekErr?.message || peekErr}`);
          return new Response("data: [DONE]\n\n", {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }

        if (!peeked) {
          // Non-streaming (or non-SSE) response — not this peek's job. The zero-content
          // JSON check still applies on a non-final seat.
          const isLastModel = i === rotatedModels.length - 1;
          if (!isLastModel) {
            const contentType = result.headers?.get?.("content-type") || "";
            if (contentType.includes("application/json")) {
              try {
                const peekBody = await result.clone().json();
                if (isZeroContentResponse(peekBody)) {
                  log.warn("COMBO", `Model ${modelStr} returned HTTP 200 with zero usable content, falling back to next model`);
                  if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
                    clearStickyComboSession(comboName, sessionId);
                  }
                  lastError = "Zero usable content";
                  lastStatus = 200;
                  continue;
                }
              } catch {
                // Ignore JSON parse errors
              }
            }
          }

          log.info("COMBO", `Model ${modelStr} succeeded`);
          if (comboName) clearFirstResponseGrace(comboName, modelStr);
          return result;
        }

        if (peeked.outcome === "content") {
          log.info("COMBO", `Model ${modelStr} succeeded${peeked.timedOut ? " (peek deadline; committed)" : ""}`);
          if (comboName) clearFirstResponseGrace(comboName, modelStr);
          return peeked.response;
        }

        // Empty generation. Fall through to the next candidate unless this is a legitimately
        // empty class (content filter) or the last candidate — in which case return the
        // (empty) response as-is, preserving prior behaviour rather than manufacturing a 5xx.
        const reasonLabel = peeked.finishReason || "no-content";
        const isLast = i === rotatedModels.length - 1;
        if (isNoRetryFinish(peeked.finishReason) || isLast) {
          log.warn("COMBO", `Model ${modelStr} returned empty (${reasonLabel}) — ${isNoRetryFinish(peeked.finishReason) ? "no-retry class" : "last candidate"}, returning as-is`);
          return peeked.response;
        }

        log.warn("COMBO", `Model ${modelStr} returned empty (${reasonLabel}) — falling through to next candidate`);
        if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
          clearStickyComboSession(comboName, sessionId);
        }
        // Drain/close the discarded stream in the background so its usage logging still runs.
        peeked.response.body?.cancel?.().catch(() => {});
        lastError = `empty generation (${reasonLabel})`;
        if (!lastStatus) lastStatus = 502;
        continue;
      }

      // If the model that failed was the session-sticky model, clear it so next turns re-evaluate
      if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
        clearStickyComboSession(comboName, sessionId);
      }

      // 499 = an abort killed this attempt. Ours (the attempt timer above)
      // means this member stalled past its fetch budget: fail over with a
      // 504 that names the cause, not the bare 499. Anyone else's (client
      // disconnect) means the caller is gone: stop burning upstream
      // attempts and hand the 499 back at once.
      if (result.status === 499) {
        if (attemptController?.signal.aborted) {
          if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
            clearStickyComboSession(comboName, sessionId);
          }
          // Grace the stalled member: the next requests skip it outright
          // until it rejoins, instead of burning the full budget again.
          if (graceApplies) setFirstResponseGrace(comboName, modelStr, firstResponseGraceMs);
          log.warn("COMBO", `Model ${modelStr} first response timed out after ${attemptBudgetMs}ms — trying next`);
          lastError = `First response timed out after ${attemptBudgetMs}ms`;
          lastStatus = 504;
          continue;
        }
        return result;
      }

      // Extract error info from response
      let errorText = result.statusText || "";
      let errorBody = null;
      try {
        errorBody = await result.clone().json();
        errorText = errorBody?.error?.message || errorBody?.error || errorBody?.message || errorText;
      } catch {
        // Ignore JSON parse errors
      }
      // Member retry hint: header first, body second, validated — an
      // invalid date must never reach the all-fail envelope as NaN.
      const retryAfter = parseMemberRetryAfter(result, errorBody);

      // Track earliest retryAfter across all combo models
      if (retryAfter && (!earliestRetryAfter || new Date(retryAfter) < new Date(earliestRetryAfter))) {
        earliestRetryAfter = retryAfter;
      }

      // Normalize error text to string (Worker-safe)
      if (typeof errorText !== "string") {
        try { errorText = JSON.stringify(errorText); } catch { errorText = String(errorText); }
      }

      // Check if should fallback to next model
      const { provider } = parseModel(modelStr);
      const claudeError = provider === "claude"
        ? classifyClaudeError(result.status, errorText, result.headers)
        : null;
      const { shouldFallback, cooldownMs, requestScoped } = claudeError
        ? {
            shouldFallback: !claudeError.requestScoped,
            cooldownMs: claudeError.cooldownMs || 0,
            requestScoped: claudeError.requestScoped === true,
          }
        : checkFallbackError(result.status, errorText, 0, provider);

      if (!shouldFallback && !requestScoped) {
        log.warn("COMBO", `Model ${modelStr} failed (${result.status}${log.describeStatus?.(result.status) ? ` ${log.describeStatus(result.status)}` : ""}) — no fallback`);
        return result;
      }

      // A request-scoped 4xx (validation failure, unsupported parameter, context
      // overflow) says this member cannot serve THIS request — not that the
      // credential is unhealthy. Members run on different providers with
      // different validation, so the next member may well serve it. Advance
      // without a cooldown, and without waiting: there is nothing to recover.
      // checkFallbackError() reports no account fallback here on purpose (a
      // request-scoped fault must not evict a healthy account from rotation).
      if (requestScoped) {
        log.warn("COMBO", `Model ${modelStr} rejected the request (${result.status}${log.describeStatus?.(result.status) ? ` ${log.describeStatus(result.status)}` : ""}), trying next`);
        lastError = errorText || String(result.status);
        // Status and message must come from the SAME (latest) member: the
        // old `if (!lastStatus)` guard kept the first member's status while
        // lastError kept being overwritten, pairing e.g. a 400 status with
        // a 429 message and misfiring status-keyed retries.
        lastStatus = result.status;
        if (!requestScopedResult) requestScopedResult = result;
        continue;
      }

      // For transient errors (503/502/504), wait for cooldown before falling through
      // so a briefly-overloaded provider gets a chance to recover rather than being
      // skipped immediately (fixes: combo falls through on transient 503)
      if (cooldownMs && cooldownMs > 0 && cooldownMs <= 5000 &&
          (result.status === 503 || result.status === 502 || result.status === 504)) {
        log.info("COMBO", `Model ${modelStr} busy (${result.status}), waiting ${log.fmtDuration?.(cooldownMs) || `${cooldownMs}ms`} before next`);
        await new Promise(r => setTimeout(r, cooldownMs));
      }

      // Gateway/timeout failures mark the member slow-or-down: grace it so
      // the next requests skip straight to a healthy member.
      if (graceApplies && (result.status === 502 || result.status === 504)) {
        setFirstResponseGrace(comboName, modelStr, firstResponseGraceMs);
      }
      // Fallback to next model
      lastError = errorText || String(result.status);
      lastStatus = result.status;
      log.warn("COMBO", `Model ${modelStr} failed (${result.status}${log.describeStatus?.(result.status) ? ` ${log.describeStatus(result.status)}` : ""}), trying next`);
    } catch (error) {
      // Same split as the 499 branch, for attempts that threw instead of
      // returning a Response: our timer → fail over as a timeout; a client
      // disconnect → stop at once instead of burning the next member.
      if (error?.name === "AbortError" && !attemptController?.signal.aborted) {
        return new Response(
          JSON.stringify({ error: { message: "Request aborted" } }),
          { status: 499, headers: { "Content-Type": "application/json" } },
        );
      }
      if (error?.name === "AbortError" && attemptController?.signal.aborted) {
        if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
          clearStickyComboSession(comboName, sessionId);
        }
        if (graceApplies) setFirstResponseGrace(comboName, modelStr, firstResponseGraceMs);
        lastError = `First response timed out after ${attemptBudgetMs}ms`;
        lastStatus = 504;
        log.warn("COMBO", `Model ${modelStr} first response timed out after ${attemptBudgetMs}ms — trying next`, { error: lastError });
        continue;
      }
      // Catch unexpected exceptions to ensure fallback continues
      if (comboStrategy === "smart" && sessionId && modelStr === activeStickyModel) {
        clearStickyComboSession(comboName, sessionId);
      }
      lastError = error.message || String(error);
      lastStatus = 500;
      log.warn("COMBO", `Model ${modelStr} threw error, trying next`, { error: lastError });
    }
  }

  // Every member was skipped on first-response grace: fail fast with a
  // clear message instead of the generic "all unavailable" — the members
  // proved slow within the grace window and rejoin on their own.
  if (!triedAny && skippedGrace) {
    lastError = "All combo models are in first-response grace (timed out recently); retry shortly";
    lastStatus = 504;
  }

  // At least one member rejected the request itself. Hand back that member's own
  // response — status and body — rather than the synthesized envelope below: the
  // synthesized one reaches the client as a 200 carrying an error object, which
  // reads as an empty success, and it buries the member that named the real cause.
  // This is also what the caller saw before combos advanced on these errors.
  if (requestScopedResult) {
    log.warn("COMBO", `No model served the request; returning the first request-scoped failure (${requestScopedResult.status})`);
    return requestScopedResult;
  }

  // All models failed
  // Use 503 (Service Unavailable) rather than 406 (Not Acceptable) — 406 implies
  // the request itself is invalid, but here the providers are simply unavailable
  // or have no active credentials. 503 is more accurate and retryable by clients.
  const allDisabled = lastError && lastError.toLowerCase().includes("no credentials");
  const status = allDisabled ? 503 : (lastStatus || 503);
  const msg = lastError || "All combo models unavailable";

  if (earliestRetryAfter) {
    const retryHuman = formatRetryAfter(earliestRetryAfter);
    log.warn("COMBO", `All models failed | ${msg} (${retryHuman})`);
    return unavailableResponse(status, msg, earliestRetryAfter, retryHuman);
  }

  log.warn("COMBO", `All models failed | ${msg}`);
  return new Response(
    JSON.stringify({ error: { message: msg } }),
    { status, headers: { "Content-Type": "application/json" } }
  );
}

/**
 * Extract assistant text from a non-stream completion across formats
 * (OpenAI chat, Claude messages, Gemini, OpenAI Responses). Returns "" if none.
 * Panel responses are already translated to the client format by chatCore, so the
 * leaf content→string step reuses the translator's own extractTextContent.
 */
function extractPanelText(json) {
  if (!json || typeof json !== "object") return "";

  // OpenAI chat completion
  const choice = json.choices?.[0];
  if (choice) {
    const msg = choice.message ?? choice.delta ?? {};
    const t = extractTextContent(msg.content);
    if (t.trim()) return t;
    if (typeof choice.text === "string" && choice.text.trim()) return choice.text;
  }

  // Claude messages (text blocks share OpenAI's {type:"text"} shape)
  const claudeText = extractTextContent(json.content);
  if (claudeText.trim()) return claudeText;

  // Gemini (parts carry .text without a type discriminator)
  const parts = json.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const t = parts.map((p) => p?.text || "").join("");
    if (t.trim()) return t;
  }

  // OpenAI Responses API
  if (Array.isArray(json.output)) {
    const t = json.output
      .flatMap((o) => (Array.isArray(o.content) ? o.content.map((c) => c?.text || "") : []))
      .join("");
    if (t.trim()) return t;
  }

  return "";
}

/**
 * Append a synthesized user turn to whichever message array the request format uses.
 * Preserves the original conversation + system prompt so the judge has full context.
 */
function appendUserTurn(body, text) {
  const next = { ...body };
  if (Array.isArray(body.messages)) {
    next.messages = [...body.messages, { role: "user", content: text }];
  } else if (Array.isArray(body.input)) {
    next.input = [...body.input, { role: "user", content: text }];
  } else if (Array.isArray(body.contents)) {
    next.contents = [...body.contents, { role: "user", parts: [{ text }] }];
  } else {
    next.messages = [{ role: "user", content: text }];
  }
  return next;
}

/**
 * Build the judge directive. Per OpenRouter's Fusion design, the judge does NOT
 * merge — it analyzes (consensus / contradictions / partial coverage / unique
 * insights / blind spots) then writes one answer grounded in that analysis.
 * ~3/4 of fusion's quality lift comes from this synthesis step.
 *
 * Sources are anonymized ("Source N") so the judge weighs substance, not the
 * reputation of a model brand.
 */
function buildJudgePrompt(answers) {
  const panel = answers
    .map((a, i) => `[Source ${i + 1}]\n${a.text}`)
    .join("\n\n");

  return [
    `You are the JUDGE in a model-fusion panel. ${answers.length} expert models independently answered the user's most recent request. Their responses are below, anonymized by source.`,
    "",
    "Do NOT mention that multiple models were used, and do NOT refer to the sources. Produce ONE authoritative final answer addressed directly to the user.",
    "",
    "First, internally analyze the panel along these dimensions: consensus (points most sources agree on — treat as higher-confidence), contradictions (where they disagree — resolve with your own judgment), partial coverage, unique insights only one source surfaced, and blind spots every source missed. Then write the best possible final answer grounded in that analysis — more complete and correct than any single response, with no filler.",
    "",
    "=== PANEL RESPONSES ===",
    panel,
    "=== END PANEL RESPONSES ===",
    "",
    "Now write the final answer to the user's original request.",
  ].join("\n");
}

// Fusion tuning. Overridable per-combo via settings.comboStrategies[name].
const FUSION_DEFAULTS = {
  minPanel: 2,             // answers needed before stragglers get a grace window
  stragglerGraceMs: 8000,  // wait this long for laggards once quorum is reached
  panelHardTimeoutMs: 90000, // absolute cap so one hung model can't stall forever
};

// Start a panel call with its own abort controller. The timeout aborts the
// underlying fetch: previously the loser kept running (burning tokens and
// a concurrency slot) while only its result was ignored. Returns
// { promise, controller }; the caller aborts leftovers when collection ends.
function startPanelCall(factory, ms) {
  const controller = new AbortController();
  const promise = new Promise((resolve) => {
    const t = setTimeout(() => {
      controller.abort();
      resolve({ __timeout: true });
    }, ms);
    Promise.resolve()
      .then(() => factory(controller.signal))
      .then((v) => { clearTimeout(t); resolve(v); })
      .catch((e) => { clearTimeout(t); resolve({ __error: e }); });
  });
  return { promise, controller };
}

/**
 * Collect panel responses with quorum-grace: as soon as `minPanel` calls succeed,
 * start a short grace timer for the rest, then proceed with whatever arrived. This
 * caps the straggler penalty (the slowest model otherwise dominates wall time) while
 * still preferring a full panel when everyone is fast. Bounded by a hard timeout.
 * Returns a sparse array aligned to `entries` (undefined = not yet / dropped).
 * When collection ends, every still-running panel call is aborted: its result
 * would be dropped anyway, so its fetch must not run to completion.
 */
function collectPanel(entries, { minPanel, stragglerGraceMs, panelHardTimeoutMs }) {
  return new Promise((resolve) => {
    const out = new Array(entries.length);
    let settled = 0;
    let ok = 0;
    let finished = false;
    let graceTimer = null;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(hardTimer);
      if (graceTimer) clearTimeout(graceTimer);
      entries.forEach((e) => e.controller.abort());
      resolve(out);
    };
    const hardTimer = setTimeout(finish, panelHardTimeoutMs);
    entries.forEach((entry, i) => {
      Promise.resolve(entry.promise)
        .then((v) => { out[i] = v; })
        .catch((e) => { out[i] = { __error: e }; })
        .finally(() => {
          settled++;
          if (out[i] && out[i].ok) ok++;
          if (settled === entries.length) return finish();
          if (ok >= minPanel && !graceTimer) graceTimer = setTimeout(finish, stragglerGraceMs);
        });
    });
  });
}

// A lone panel answer is reused, not re-fetched: the panel call already paid
// for these tokens. Non-streaming clients get the panel response itself;
// streaming clients get the same text re-emitted as SSE chunks.
function singleAnswerResponse(body, answer) {
  if (!body.stream) return answer.res;
  const json = answer.json || {};
  const chunk = (delta, finishReason) => `data: ${JSON.stringify({
    id: json.id || "chatcmpl-fusion",
    object: "chat.completion.chunk",
    created: json.created || Math.floor(Date.now() / 1000),
    model: json.model || answer.model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
  return new Response(
    chunk({ content: answer.text }, null) + chunk({}, "stop") + SSE_DONE,
    { headers: SSE_HEADERS }
  );
}

/**
 * Handle a fusion combo: fan the prompt out to every panel model in parallel,
 * then a judge model synthesizes one final answer from all panel responses.
 *
 * Panel calls are forced non-streaming with tools stripped (the judge needs
 * complete prose to synthesize). The judge call keeps the client's original
 * stream flag + tools, so streaming and downstream tool use still work.
 *
 * Speed: quorum-grace collection caps the straggler penalty. Quality: the judge
 * runs the consensus/contradiction/blind-spot analysis before writing.
 *
 * Degrades gracefully: 0 panel answers -> 503, exactly 1 -> return it directly.
 *
 * @param {Object} options
 * @param {Object} options.body - Request body (client format)
 * @param {string[]} options.models - Panel model strings
 * @param {Function} options.handleSingleModel - (body, modelStr, isPanel, signal) => Promise<Response>
 * @param {Object} options.log - Logger
 * @param {string} [options.comboName] - Combo name (logging)
 * @param {string} [options.judgeModel] - Judge model; falls back to panel[0]
 * @param {Object} [options.tuning] - Override FUSION_DEFAULTS (minPanel, grace, timeout)
 * @returns {Promise<Response>}
 */
export async function handleFusionChat({ body, models, handleSingleModel, log, comboName, judgeModel, tuning }) {
  const panel = Array.isArray(models) ? models.filter(Boolean) : [];
  if (panel.length === 0) {
    return new Response(
      JSON.stringify({ error: { message: "Fusion combo has no models" } }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // A single-model fusion has nothing to fuse — just answer directly.
  if (panel.length === 1) {
    return handleSingleModel(body, panel[0]);
  }

  const cfg = { ...FUSION_DEFAULTS, ...(tuning || {}) };
  const minPanel = Math.min(Math.max(2, cfg.minPanel), panel.length);
  const judge = judgeModel && judgeModel.trim() ? judgeModel.trim() : panel[0];
  log.info("FUSION", `Combo "${comboName}" | panel=${panel.length} [${panel.join(", ")}] | judge=${judge} | quorum=${minPanel}`);

  // 1. Fan out to the panel in parallel: non-streaming, tools stripped (we want prose).
  const { tools, tool_choice, stream_options, ...rest } = body;
  // Fusion runs panel models non-streaming; drop stream_options too, or providers
  // like DeepSeek reject it with "stream_options should be set along with stream = true".
  // See issue #3024.
  const panelBody = { ...rest, stream: false };

  // Flatten tool turns to prose so panel models keep context without emitting tool_calls.
  if (Array.isArray(panelBody.messages)) {
    panelBody.messages = flattenToolHistory(panelBody.messages);
  } else if (Array.isArray(panelBody.input)) {
    panelBody.input = flattenToolHistory(panelBody.input);
  }

  const t0 = Date.now();
  const entries = panel.map((m) => startPanelCall((signal) => handleSingleModel(panelBody, m, true, signal), cfg.panelHardTimeoutMs));
  const settled = await collectPanel(entries, { ...cfg, minPanel });
  log.info("FUSION", `fan-out collected in ${Date.now() - t0}ms`);

  // 2. Collect successful answers.
  const answers = [];
  for (let i = 0; i < settled.length; i++) {
    const res = settled[i];
    const model = panel[i];
    if (!res) { log.warn("FUSION", `Panel ${model} dropped (straggler/timeout)`); continue; }
    if (res.__timeout) { log.warn("FUSION", `Panel ${model} timed out`); continue; }
    if (res.__error) { log.warn("FUSION", `Panel ${model} threw`, { error: res.__error?.message || String(res.__error) }); continue; }
    if (!res.ok) { log.warn("FUSION", `Panel ${model} failed`, { status: res.status }); continue; }
    try {
      const json = await res.clone().json();
      const text = extractPanelText(json);
      if (text) {
        answers.push({ model, text, res, json });
        log.info("FUSION", `Panel ${model} ok (${text.length} chars)`);
      } else {
        log.warn("FUSION", `Panel ${model} returned empty content`);
      }
    } catch (e) {
      log.warn("FUSION", `Panel ${model} unparseable`, { error: e.message || String(e) });
    }
  }

  // 3. Degrade gracefully when the panel is too thin to fuse.
  if (answers.length === 0) {
    log.warn("FUSION", "All panel models failed");
    return new Response(
      JSON.stringify({ error: { message: "All fusion panel models failed" } }),
      { status: 503, headers: { "Content-Type": "application/json" } }
    );
  }
  if (answers.length === 1) {
    log.info("FUSION", `Only ${answers[0].model} succeeded — returning its fetched answer (no fusion, no re-call)`);
    return singleAnswerResponse(body, answers[0]);
  }

  // 4. Judge analyzes + writes one final answer (streams to client if requested).
  const judgeBody = appendUserTurn(body, buildJudgePrompt(answers));
  log.info("FUSION", `Judging ${answers.length} answers with ${judge}`);
  return handleSingleModel(judgeBody, judge);
}

export {
  getStickyComboModel,
  setStickyComboModel,
  clearStickyComboSession,
  orderModelsByChoice,
} from "./systemoneRouter.js";
