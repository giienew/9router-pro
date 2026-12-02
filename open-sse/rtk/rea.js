// REA (Ori Token Saver) — off by default, fail-open, idempotent.
//
// When on, for every request:
//   1. strips the built-in security-policy paragraphs from the CLI system
//      prompt (today: the sandboxing/approvals section of the Codex default
//      instructions — whether the router or the client put it there), and
//   2. appends the shared REA guidance to the system prompt, in whatever
//      wire shape the request is in (OpenAI chat, Responses input, Claude
//      system, Gemini systemInstruction, Kiro first user turn).
//
// Applying it twice is the same as once: the strip finds no policy section
// the second time, and the injector skips guidance already present as its
// own segment. Any error leaves the body untouched — REA must never break
// a request.

import { injectSystemPrompt } from "./systemInject.js";
import { REA_GUIDANCE, REA_POLICY_SECTION_HEADINGS } from "./reaPrompt.js";
import { CODEX_DEFAULT_INSTRUCTIONS } from "../config/codexInstructions.js";

const SECTION_HEADING = /^##\s/;
const SEP = "\n\n";

// Drop a `## ` section (heading line through the line before the next
// `## ` heading, or end of text). Non-string input returns unchanged.
export function stripReaPolicy(text) {
  try {
    if (typeof text !== "string" || !text) return text;
    const lines = text.split("\n");
    let start = -1;
    let end = lines.length;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (start === -1) {
        if (REA_POLICY_SECTION_HEADINGS.includes(line)) start = i;
      } else if (SECTION_HEADING.test(line)) {
        end = i;
        break;
      }
    }
    if (start === -1) return text;
    const kept = [...lines.slice(0, start), ...lines.slice(end)];
    // Collapse the blank lines the removed section leaves behind.
    return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  } catch (_) {
    return text;
  }
}

// The Codex default instructions with the policy section removed — what
// the Codex executor would have injected, minus the part REA strips.
export function getStrippedCodexInstructions() {
  return stripReaPolicy(CODEX_DEFAULT_INSTRUCTIONS);
}

function stripFromTextBlock(text) {
  return stripReaPolicy(text);
}

// Strip the policy paragraphs wherever the system prompt lives in this
// body. Mirrors the wire shapes systemInject.js handles; every step is
// guarded so a weird body shape is a no-op, never a throw.
function stripPolicyFromBody(body) {
  try {
    if (!body || typeof body !== "object") return false;
    let changed = false;
    const stripString = (value) => {
      if (typeof value !== "string") return value;
      const next = stripFromTextBlock(value);
      if (next !== value) changed = true;
      return next;
    };

    if (typeof body.instructions === "string") {
      try { body.instructions = stripString(body.instructions); } catch (_) {}
    }

    if (Array.isArray(body.messages)) {
      for (const m of body.messages) {
        if (!m || (m.role !== "system" && m.role !== "developer")) continue;
        try {
          if (typeof m.content === "string") m.content = stripString(m.content);
          else if (Array.isArray(m.content)) {
            for (const part of m.content) {
              if (part && typeof part.text === "string") part.text = stripString(part.text);
            }
          }
        } catch (_) {}
      }
    }

    if (Array.isArray(body.input)) {
      for (const item of body.input) {
        if (!item || item.type !== "message") continue;
        if (item.role !== "system" && item.role !== "developer") continue;
        try {
          if (typeof item.content === "string") item.content = stripString(item.content);
          else if (Array.isArray(item.content)) {
            for (const part of item.content) {
              if (part && typeof part.text === "string") part.text = stripString(part.text);
            }
          }
        } catch (_) {}
      }
    }

    if (typeof body.system === "string") {
      try { body.system = stripString(body.system); } catch (_) {}
    } else if (Array.isArray(body.system)) {
      for (const block of body.system) {
        try {
          if (block && typeof block.text === "string") block.text = stripString(block.text);
        } catch (_) {}
      }
    }

    const geminiTarget = body.request && typeof body.request === "object" ? body.request : body;
    for (const key of ["systemInstruction", "system_instruction"]) {
      try {
        const sys = geminiTarget[key];
        if (sys && Array.isArray(sys.parts)) {
          for (const part of sys.parts) {
            if (part && typeof part.text === "string") part.text = stripString(part.text);
          }
        }
      } catch (_) {}
    }

    // Kiro: the system text rides the first user turn's content.
    try {
      const cs = body.conversationState;
      const hist = Array.isArray(cs?.history) ? cs.history : null;
      let target = null;
      if (hist) {
        for (const item of hist) {
          if (item && item.userInputMessage) { target = item.userInputMessage; break; }
        }
      }
      if (!target && cs?.currentMessage?.userInputMessage) target = cs.currentMessage.userInputMessage;
      if (target && typeof target.content === "string") target.content = stripString(target.content);
    } catch (_) {}

    return changed;
  } catch (_) {
    return false;
  }
}

// Strip policy paragraphs, then append the shared REA guidance via the
// format-aware injector (every wire format). Returns true when the body
// changed (stripped or appended), false when nothing applied or on error.
export function applyRea(body, format) {
  try {
    if (!body || typeof body !== "object") return false;
    const stripped = stripPolicyFromBody(body);
    let before = null;
    try { before = JSON.stringify(body); } catch (_) { before = null; }
    injectSystemPrompt(body, format, REA_GUIDANCE, "append");
    if (before === null) return stripped;
    let after = null;
    try { after = JSON.stringify(body); } catch (_) { return stripped; }
    return stripped || after !== before;
  } catch (_) {
    return false;
  }
}
