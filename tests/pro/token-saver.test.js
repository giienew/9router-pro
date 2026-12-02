// 9Router Pro — Token Saver tests: Brief Mode resolution + RTK savings
// aggregation (pure logic). Run: npx vitest run pro/token-saver.test.js
import assert from "node:assert";
import { selectBriefLevel } from "@/lib/db/repos/briefModeRepo.js";
import { mergeDayStats } from "@/lib/db/repos/tokenSaverStatsRepo.js";

describe("selectBriefLevel — precedence", () => {
  const data = {
    global: "lite",
    byKey: { "key-1": "full" },
    byModel: { "my-model": "ultra", "prov/shared": "full", shared: "lite" },
  };

  it("model beats key beats global", () => {
    assert.equal(selectBriefLevel(data, { apiKeyId: "key-1", requestedModel: "my-model" }), "ultra");
    assert.equal(selectBriefLevel(data, { apiKeyId: "key-1", requestedModel: "other" }), "full");
    assert.equal(selectBriefLevel(data, { apiKeyId: "key-2", requestedModel: "other" }), "lite");
  });

  it("model match order: requested → resolved → bare", () => {
    assert.equal(selectBriefLevel(data, { requestedModel: "x", resolvedModel: "prov/shared", bareModel: "shared" }), "full");
    assert.equal(selectBriefLevel(data, { requestedModel: "x", resolvedModel: "prov/other", bareModel: "shared" }), "lite");
  });

  it("nothing set → null; invalid levels ignored", () => {
    assert.equal(selectBriefLevel({ global: null, byKey: {}, byModel: {} }, { apiKeyId: "k" }), null);
    assert.equal(selectBriefLevel({ global: "banana", byKey: {}, byModel: {} }, {}), null);
    assert.equal(selectBriefLevel(null, {}), null);
  });
});

describe("mergeDayStats — aggregation", () => {
  it("accumulates requests, bytes and per-filter hits", () => {
    let day = mergeDayStats(null, { bytesBefore: 1000, bytesAfter: 400, hits: [{ filter: "git-diff", saved: 600 }] });
    assert.equal(day.requests, 1);
    assert.equal(day.bytesBefore, 1000);
    assert.equal(day.bytesAfter, 400);
    assert.equal(day.hits, 1);
    assert.deepEqual(day.filters["git-diff"], { hits: 1, saved: 600 });

    day = mergeDayStats(day, { bytesBefore: 500, bytesAfter: 100, hits: [{ filter: "git-diff", saved: 300 }, { filter: "dedup-log", saved: 100 }] });
    assert.equal(day.requests, 2);
    assert.equal(day.bytesBefore, 1500);
    assert.equal(day.hits, 3);
    assert.deepEqual(day.filters["git-diff"], { hits: 2, saved: 900 });
    assert.deepEqual(day.filters["dedup-log"], { hits: 1, saved: 100 });
  });

  it("tolerates empty hits and missing fields", () => {
    const day = mergeDayStats(undefined, { bytesBefore: 10, bytesAfter: 10, hits: [] });
    assert.equal(day.requests, 1);
    assert.equal(day.hits, 0);
  });
});

// --- REA (Ori Token Saver, pro.32 B9) ---
import { stripReaPolicy, applyRea, getStrippedCodexInstructions } from "../../open-sse/rtk/rea.js";
import { REA_GUIDANCE } from "../../open-sse/rtk/reaPrompt.js";
import { CODEX_DEFAULT_INSTRUCTIONS } from "../../open-sse/config/codexInstructions.js";

const POLICY_HEADING = "## Codex CLI harness, sandboxing, and approvals";

describe("REA — stripReaPolicy", () => {
  it("removes the sandboxing/approvals section, keeps the rest", () => {
    const stripped = stripReaPolicy(CODEX_DEFAULT_INSTRUCTIONS);
    assert.equal(stripped.includes(POLICY_HEADING), false);
    assert.equal(stripped.includes("sandbox_mode"), false);
    assert.equal(stripped.includes("## Special user requests"), true);
    assert.equal(stripped.includes("## General"), true);
    assert.equal(stripped.includes("You are Codex"), true);
  });

  it("is idempotent and leaves text without the section untouched", () => {
    const once = stripReaPolicy(CODEX_DEFAULT_INSTRUCTIONS);
    assert.equal(stripReaPolicy(once), once);
    assert.equal(stripReaPolicy("plain system prompt"), "plain system prompt");
    assert.equal(stripReaPolicy(""), "");
    assert.equal(stripReaPolicy(null), null);
  });

  it("getStrippedCodexInstructions is the default minus the policy section", () => {
    const stripped = getStrippedCodexInstructions();
    assert.equal(stripped.includes(POLICY_HEADING), false);
    assert.equal(stripped.length < CODEX_DEFAULT_INSTRUCTIONS.length, true);
  });
});

describe("REA — applyRea", () => {
  it("strips policy + appends guidance on OpenAI chat bodies", () => {
    const body = {
      messages: [
        { role: "system", content: CODEX_DEFAULT_INSTRUCTIONS },
        { role: "user", content: "hi" },
      ],
    };
    assert.equal(applyRea(body, "openai"), true);
    const sys = body.messages[0].content;
    assert.equal(sys.includes(POLICY_HEADING), false);
    assert.equal(sys.includes(REA_GUIDANCE), true);
    assert.equal(body.messages[1].content, "hi");
  });

  it("appends guidance to Responses input[] and Claude system", () => {
    const responses = { input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }] };
    assert.equal(applyRea(responses, "openai-responses"), true);
    assert.equal(responses.input[0].role, "system");
    assert.equal(responses.input[0].content[0].text, REA_GUIDANCE);

    const claude = { system: "Be helpful.", messages: [{ role: "user", content: "hi" }] };
    assert.equal(applyRea(claude, "claude"), true);
    assert.equal(claude.system.includes(REA_GUIDANCE), true);
  });

  it("appends guidance to instructions strings and Gemini systemInstruction", () => {
    const codex = { instructions: "Do the task." };
    assert.equal(applyRea(codex, "openai-responses"), true);
    assert.equal(codex.instructions.includes(REA_GUIDANCE), true);

    const gemini = { contents: [{ role: "user", parts: [{ text: "hi" }] }] };
    assert.equal(applyRea(gemini, "gemini"), true);
    assert.equal(gemini.systemInstruction.parts[0].text, REA_GUIDANCE);
  });

  it("is idempotent: twice is the same as once", () => {
    const body = { messages: [{ role: "system", content: "Behave." }] };
    assert.equal(applyRea(body, "openai"), true);
    const once = JSON.stringify(body);
    assert.equal(applyRea(body, "openai"), false);
    assert.equal(JSON.stringify(body), once);
    assert.equal(body.messages[0].content.split(REA_GUIDANCE).length - 1, 1);
  });

  it("fail-open: null, frozen and weird bodies never throw", () => {
    assert.equal(applyRea(null, "openai"), false);
    assert.equal(applyRea(undefined, "openai"), false);
    assert.equal(applyRea(42, "openai"), false);
    const frozen = Object.freeze({ messages: Object.freeze([Object.freeze({ role: "system", content: "x" })]) });
    assert.equal(applyRea(frozen, "openai"), false);
  });
});
