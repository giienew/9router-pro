// REA (Ori Token Saver) — shared guidance appended to the system prompt
// when the REA toggle is on, plus the built-in security-policy paragraphs
// it strips from CLI system prompts.
//
// REA guidance is one short paragraph shared across every wire format
// (OpenAI chat, Responses input, Claude system, Gemini systemInstruction,
// Kiro first user turn) — the same text the router appends for all of
// them, so a model never pays twice for the same instruction.

// The built-in policy paragraphs REA strips. Today the router synthesises
// exactly one CLI system prompt — the Codex default instructions — and the
// policy paragraph inside it is the sandboxing/approvals section. Match by
// heading so a future rewording of the section body still strips, and so a
// client that pasted the default instructions itself is stripped the same way.
export const REA_POLICY_SECTION_HEADINGS = [
  "## Codex CLI harness, sandboxing, and approvals",
];

// Appended after the strip, via the shared system injector (idempotent:
// the injector skips a prompt already present as its own segment).
export const REA_GUIDANCE =
  "REA: answer tersely and directly. Do not restate policy, approval, or sandbox reminders in replies; the harness handles permissions. State the result, the action, the reason — then the next step.";
