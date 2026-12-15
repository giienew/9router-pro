import { OPENAI_BLOCK } from "../schema/index.js";

// Client billing metadata must not become cached system instructions.
export function stripAnthropicBillingHeader(text) {
  if (typeof text !== "string") return "";
  return text.replace(/^x-anthropic-billing-header:[^\n]*(?:\r?\n)?/i, "");
}

// Collapse an OpenAI content-part array: when every part is text, join them
// into a plain string (string content is accepted by every OpenAI-compatible
// endpoint; array content is rejected by some strict ones). Otherwise the
// array is returned as-is so image/tool parts survive. A part carrying
// cache_control must never collapse when the target preserves it
// (opts.preserveCacheControl): string content cannot carry the marker, so
// joining would silently drop the client's prompt-caching breakpoint.
// Callers that do not opt in keep the marker-carrying parts uncollapsed too,
// exactly as before — the downstream filter strips markers it cannot use.
export function collapseTextParts(parts, opts = {}) {
  if (parts.length === 0) return parts;
  if (parts.some((p) => p?.cache_control)) return parts;
  if (parts.every((p) => p.type === OPENAI_BLOCK.TEXT)) {
    return parts.map((p) => p.text || "").join("\n");
  }
  return parts;
}
