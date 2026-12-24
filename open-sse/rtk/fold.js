// Fold (9Router Pro) — unbloat-inspired digest for huge tool results.
// Concept credit: GaryChen21/unbloat (MIT). Ported digest only: no vault,
// no unfold loop, so this is lossy by design and opt-in per API key.
// Deterministic: same input -> same digest (prompt-cache prefix stays hot).
export const FOLD_MIN_CHARS = 12000;
const HEAD = 20, TAIL = 20, ANCHORS = 40, MAX_DIGEST = 4200;
const ANCHOR_RE = /\b(error|warn|warning|fail|failed|exception|traceback|fatal|panic|denied|timeout)\b/i;

function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}
const clip = (l) => (l.length > 200 ? l.slice(0, 200) + "…" : l);

export function foldText(text) {
  if (typeof text !== "string" || text.length <= FOLD_MIN_CHARS) return null;
  const lines = text.split("\n");
  const anchors = [];
  for (let i = HEAD; i < lines.length - TAIL && anchors.length < ANCHORS; i++) {
    if (ANCHOR_RE.test(lines[i])) anchors.push(`${i + 1}|${clip(lines[i])}`);
  }
  // JSON schema sketch / diff file headers when present
  const extra = [];
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const v = JSON.parse(text);
      const keys = Array.isArray(v) ? (v[0] && typeof v[0] === "object" ? Object.keys(v[0]) : []) : Object.keys(v || {});
      extra.push(`json: ${Array.isArray(v) ? `array[${v.length}]` : "object"} keys=${keys.slice(0, 30).join(",")}`);
    } catch { /* not clean JSON */ }
  }
  for (const l of lines) {
    if (extra.length >= 12) break;
    if (l.startsWith("diff --git ") || l.startsWith("+++ ") || l.startsWith("--- ")) extra.push(clip(l));
  }
  const out = [
    `[folded tool output: ${lines.length} lines, ${text.length} chars, hash ${fnv1a(text)} — head/tail + error anchors kept verbatim with line numbers; middle omitted]`,
    ...extra,
    ...lines.slice(0, HEAD).map(clip),
    ...(anchors.length ? [`--- anchors (${anchors.length}) ---`, ...anchors] : []),
    `--- tail ---`,
    ...lines.slice(-TAIL).map(clip),
  ].join("\n");
  if (out.length > MAX_DIGEST || out.length >= text.length / 2) return null;
  return out;
}
