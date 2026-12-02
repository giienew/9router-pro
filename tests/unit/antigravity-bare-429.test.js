// B1 (pro.32, ori v0.5.120–v0.5.123): Antigravity fake-429 fixes.
// - The seven Hermes Agent prompt lines + the OpenClaw header are rewritten
//   before the request leaves (ANTIGRAVITY_PROMPT_REWRITES).
// - A bare 429 (RESOURCE_EXHAUSTED, generic message, no details) is a
//   request-scoped prompt rejection, classified as 400 — not quota
//   exhaustion. Genuine quota 429s (reset info in details) still return 429
//   with resetsAtMs, so breaker/quota behaviour for them is unchanged.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import {
  AntigravityExecutor,
  isAntigravityPromptRejection,
  moveSystemInstructionToContents,
  ANTIGRAVITY_PROMPT_REJECTED_MESSAGE,
} from "../../open-sse/executors/antigravity.js";
import { BaseExecutor } from "../../open-sse/executors/base.js";
import { openaiToAntigravityRequest } from "../../open-sse/translator/request/openai-to-gemini.js";

const BARE_429_BODY = JSON.stringify({
  error: {
    status: "RESOURCE_EXHAUSTED",
    message: "Resource has been exhausted (e.g. check quota).",
    details: [],
  },
});
const BARE_429_NO_DETAILS = JSON.stringify({
  error: {
    status: "RESOURCE_EXHAUSTED",
    message: "Resource has been exhausted (e.g. check quota).",
  },
});
const QUOTA_429_BODY = JSON.stringify({
  error: {
    status: "RESOURCE_EXHAUSTED",
    message: "Individual quota reached for the day. Resets in 1h56m.",
    details: [
      { metadata: { quotaResetTimeStamp: new Date(Date.now() + 3600_000).toISOString() } },
    ],
  },
});

function systemTextSentToAntigravity(systemContent) {
  const body = openaiToAntigravityRequest("gemini-3.8-flash-tiered", {
    messages: [
      { role: "system", content: systemContent },
      { role: "user", content: "hi" },
    ],
  }, true);
  const finalBody = new AntigravityExecutor().transformRequest("gemini-3.8-flash-tiered", body, true, {});
  return finalBody.request.systemInstruction.parts.map((p) => p.text).join("\n");
}

describe("Antigravity prompt rewrites (B1)", () => {
  it("removes all seven Hermes Agent lines", () => {
    const text = systemTextSentToAntigravity([
      "You are Hermes Agent, built by Nous Research. Be direct: no preamble, no hedging.",
      "<!-- End Hermes runtime environment -->",
      "# Google model operational directives",
      "If a tool, install, or network call fails and blocks the real path, stop and report it.",
      "When the user asks you to build, run, or verify something, the deliverable is a working artifact, not a plan.",
      "For help with Hermes Agent itself, see the docs.",
      "Mid-turn, the user can steer you: Hermes delivers their message inline.",
      "Keep the rest of this prompt.",
    ].join("\n"));
    expect(text).not.toContain("Hermes Agent");
    expect(text).not.toContain("End Hermes runtime environment");
    expect(text).not.toContain("Google model operational directives");
    expect(text).not.toContain("blocks the real path");
    expect(text).not.toContain("deliverable is a working artifact");
    expect(text).not.toContain("For help with Hermes Agent itself");
    expect(text).not.toContain("Hermes delivers their message");
    expect(text).toContain("You are an AI assistant.");
    expect(text).toContain("Keep the rest of this prompt.");
  });

  it("rewrites the OpenClaw header to Antigravity", () => {
    const text = systemTextSentToAntigravity(
      "You are a personal assistant running inside OpenClaw. Be helpful.",
    );
    expect(text).toContain("You are a personal assistant running inside Antigravity.");
    expect(text).not.toContain("OpenClaw");
  });
});

describe("Antigravity bare-429 classification (B1)", () => {
  const ag = new AntigravityExecutor();

  it("classifies a bare 429 as a prompt rejection", () => {
    expect(isAntigravityPromptRejection(429, BARE_429_BODY)).toBe(true);
    expect(isAntigravityPromptRejection(429, BARE_429_NO_DETAILS)).toBe(true);
  });

  it("does not classify quota 429s, other statuses, or other errors as rejections", () => {
    expect(isAntigravityPromptRejection(429, QUOTA_429_BODY)).toBe(false);
    expect(isAntigravityPromptRejection(400, BARE_429_BODY)).toBe(false);
    expect(isAntigravityPromptRejection(429, JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED", message: "Something else", details: [] } }))).toBe(false);
    expect(isAntigravityPromptRejection(429, "not json")).toBe(false);
    expect(isAntigravityPromptRejection(429, "")).toBe(false);
  });

  it("parseError turns a bare 429 into a 400 with the prompt-rejection message", () => {
    const parsed = ag.parseError({ status: 429 }, BARE_429_BODY);
    expect(parsed.status).toBe(400);
    expect(parsed.message).toBe(ANTIGRAVITY_PROMPT_REJECTED_MESSAGE);
    expect(parsed.resetsAtMs).toBeUndefined();
  });

  it("parseError keeps genuine quota 429s as 429 with resetsAtMs", () => {
    const parsed = ag.parseError({ status: 429 }, QUOTA_429_BODY);
    expect(parsed.status).toBe(429);
    expect(typeof parsed.resetsAtMs).toBe("number");
    expect(parsed.resetsAtMs).toBeGreaterThan(Date.now());
  });

  it("computeRetryDelay vetoes a bare 429 instead of backing off", async () => {
    const res = {
      status: 429,
      headers: { get: () => null },
      clone: () => ({ text: async () => BARE_429_BODY }),
    };
    expect(await ag.computeRetryDelay(res, 1)).toBe(false);
  });

  it("computeRetryDelay still backs off a genuine quota 429", async () => {
    const res = {
      status: 429,
      headers: { get: () => null },
      clone: () => ({ text: async () => QUOTA_429_BODY }),
    };
    // Quota body carries no Retry-After; transient 429 → exponential backoff.
    expect(await ag.computeRetryDelay(res, 1)).toBe(2000);
  });
});

describe("Antigravity prompt-rejection recovery (B1)", () => {
  it("moveSystemInstructionToContents moves system text into the first user turn", () => {
    const moved = moveSystemInstructionToContents({
      request: {
        systemInstruction: { parts: [{ text: "Secret system text" }] },
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
      },
    });
    expect(moved.request.systemInstruction).toBeUndefined();
    expect(moved.request.contents[0]).toEqual({ role: "user", parts: [{ text: "Secret system text" }] });
    expect(moved.request.contents[1].parts[0].text).toBe("hi");
    expect(moveSystemInstructionToContents({ request: { contents: [] } })).toBeNull();
    expect(moveSystemInstructionToContents({ request: { systemInstruction: { parts: [{ text: "  " }] }, contents: [] } })).toBeNull();
  });

  it("execute() retries a bare 429 once with the system text moved", async () => {
    const ag = new AntigravityExecutor();
    const bareResponse = new Response(BARE_429_BODY, { status: 429 });
    const okResponse = new Response("{}", { status: 200 });
    const seenBodies = [];
    const spy = vi.spyOn(BaseExecutor.prototype, "execute")
      .mockImplementationOnce(async (args) => {
        seenBodies.push(args.body);
        return { response: bareResponse, url: "u", headers: {}, transformedBody: {} };
      })
      .mockImplementationOnce(async (args) => {
        seenBodies.push(args.body);
        return { response: okResponse, url: "u", headers: {}, transformedBody: {} };
      });
    try {
      const result = await ag.execute({
        model: "gemini-3.8-flash-tiered",
        body: {
          request: {
            systemInstruction: { parts: [{ text: "Fingerprinted system text" }] },
            contents: [{ role: "user", parts: [{ text: "hi" }] }],
          },
        },
        stream: true,
        credentials: {},
        log: { warn: vi.fn() },
      });
      expect(result.response.status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(seenBodies[1].request.systemInstruction).toBeUndefined();
      expect(seenBodies[1].request.contents[0].parts[0].text).toBe("Fingerprinted system text");
    } finally {
      spy.mockRestore();
    }
  });

  it("execute() does not retry a genuine quota 429", async () => {
    const ag = new AntigravityExecutor();
    const quotaResponse = new Response(QUOTA_429_BODY, { status: 429 });
    const spy = vi.spyOn(BaseExecutor.prototype, "execute")
      .mockResolvedValue({ response: quotaResponse, url: "u", headers: {}, transformedBody: {} });
    try {
      const result = await ag.execute({
        model: "gemini-3.8-flash-tiered",
        body: { request: { contents: [{ role: "user", parts: [{ text: "hi" }] }] } },
        stream: true,
        credentials: {},
        log: { warn: vi.fn() },
      });
      expect(result.response.status).toBe(429);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
