// Basic Chat audit — bounded history/request, stream parsing, and the
// proxy's request validation + non-SSE handling.
// Run: ./tests/node_modules/.bin/vitest run --config tests/vitest.config.js tests/unit/basic-chat.test.js
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  BASIC_CHAT_LIMITS,
  buildRequestMessages,
  extractUpstreamError,
  readStreamChunk,
  sanitizeSessions,
  stripSessionsForStorage,
  validateBasicChatRequest,
} from "../../src/lib/basicChat.js";

describe("sanitizeSessions", () => {
  it("drops malformed entries, dedupes, and repairs a stuck streaming turn", () => {
    const sessions = sanitizeSessions([
      null,
      { id: "a", title: "One", modelId: "oc/x", messages: [
        { id: "m1", role: "user", content: "hi" },
        { id: "m1", role: "user", content: "dupe" },
        { id: "m2", role: "system", content: "nope" },
        { id: "m3", role: "assistant", content: "partial", status: "streaming" },
        { id: "m4", role: "assistant", content: 42 },
      ] },
      { id: "a", messages: [] },
      { messages: [] },
    ]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].messages.map((m) => m.id)).toEqual(["m1", "m3", "m4"]);
    expect(sessions[0].messages[1].status).toBe("stopped");
    expect(sessions[0].messages[2].content).toBe("");
  });

  it("bounds session and message counts", () => {
    const many = Array.from({ length: BASIC_CHAT_LIMITS.maxSessions + 5 }, (_, i) => ({
      id: `s${i}`,
      messages: Array.from({ length: BASIC_CHAT_LIMITS.maxMessagesPerSession + 5 }, (_, j) => ({
        id: `m${j}`, role: "user", content: "x",
      })),
    }));
    const sessions = sanitizeSessions(many);
    expect(sessions).toHaveLength(BASIC_CHAT_LIMITS.maxSessions);
    expect(sessions[0].messages).toHaveLength(BASIC_CHAT_LIMITS.maxMessagesPerSession);
  });

  it("returns [] for non-array storage", () => {
    expect(sanitizeSessions(null)).toEqual([]);
    expect(sanitizeSessions("junk")).toEqual([]);
  });
});

describe("stripSessionsForStorage", () => {
  it("removes attachment data URLs but keeps metadata", () => {
    const stored = stripSessionsForStorage([{
      id: "a",
      messages: [{
        id: "m1", role: "user", content: "look",
        attachments: [{ id: "i1", name: "photo.png", type: "image/png", dataUrl: "data:image/png;base64,AAAA" }],
      }],
    }]);
    expect(stored[0].messages[0].attachments).toEqual([
      { id: "i1", name: "photo.png", type: "image/png" },
    ]);
    expect(JSON.stringify(stored)).not.toContain("base64");
  });
});

describe("buildRequestMessages", () => {
  it("excludes error/empty/streaming assistant turns", () => {
    const messages = buildRequestMessages([
      { role: "user", content: "one" },
      { role: "assistant", content: "Error: boom", status: "error" },
      { role: "assistant", content: "", status: "done" },
      { role: "user", content: "two" },
      { role: "assistant", content: "", status: "streaming" },
    ]);
    expect(messages).toEqual([
      { role: "user", content: "one" },
      { role: "user", content: "two" },
    ]);
  });

  it("sends images only on the latest user turn, placeholder for older image-only turns", () => {
    const image = { id: "i", name: "a.png", type: "image/png", dataUrl: "data:image/png;base64,AAAA" };
    const messages = buildRequestMessages([
      { role: "user", content: "", attachments: [image] },
      { role: "assistant", content: "nice", status: "done" },
      { role: "user", content: "and this", attachments: [image] },
    ]);
    expect(messages[0].content).toContain("attached an image earlier");
    expect(messages[2].content).toEqual([
      { type: "text", text: "and this" },
      { type: "image_url", image_url: { url: image.dataUrl } },
    ]);
  });

  it("windows to the recent messages and never opens with an assistant turn", () => {
    const history = [];
    for (let i = 0; i < 60; i += 1) {
      history.push({ role: i % 2 ? "assistant" : "user", content: `m${i}`, status: "done" });
    }
    history.push({ role: "user", content: "last" });
    const messages = buildRequestMessages(history);
    expect(messages.length).toBeLessThanOrEqual(BASIC_CHAT_LIMITS.maxRequestMessages);
    expect(messages[0].role).toBe("user");
    expect(messages[messages.length - 1]).toEqual({ role: "user", content: "last" });
  });
});

describe("readStreamChunk", () => {
  it("reads content deltas and reasoning separately", () => {
    expect(readStreamChunk({ choices: [{ delta: { content: "hi" } }] }))
      .toEqual({ text: "hi", reasoning: "", error: "" });
    expect(readStreamChunk({ choices: [{ delta: { reasoning_content: "thinking" } }] }))
      .toEqual({ text: "", reasoning: "thinking", error: "" });
    expect(readStreamChunk({ choices: [{ delta: { content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] } }] }).text)
      .toBe("ab");
  });

  it("surfaces a mid-stream error frame instead of swallowing it", () => {
    expect(readStreamChunk({ error: { message: "upstream died" } }).error).toBe("upstream died");
    expect(readStreamChunk({ error: "nope" }).error).toBe("nope");
  });
});

describe("extractUpstreamError", () => {
  it("parses JSON errors and strips HTML, bounded", () => {
    expect(extractUpstreamError('{"error":{"message":"bad model"}}', 400)).toBe("bad model");
    expect(extractUpstreamError("<html><body><h1>502 Bad Gateway</h1></body></html>", 502))
      .toBe("502 Bad Gateway");
    expect(extractUpstreamError("", 503)).toBe("HTTP 503");
    expect(extractUpstreamError("x".repeat(900), 500)).toHaveLength(500);
  });
});

describe("validateBasicChatRequest", () => {
  const valid = {
    keyId: "k1",
    model: " oc/model ",
    messages: [{ role: "user", content: "hi", extra: "dropped" }],
    stream: false,
    temperature: 9,
  };

  it("normalizes and forwards only role/content", () => {
    expect(validateBasicChatRequest(valid)).toEqual({
      keyId: "k1",
      model: "oc/model",
      messages: [{ role: "user", content: "hi" }],
    });
  });

  it("rejects missing key/model, bad roles, and a trailing assistant turn", () => {
    expect(validateBasicChatRequest({ ...valid, keyId: "" }).error).toBeTruthy();
    expect(validateBasicChatRequest({ ...valid, model: "a\nb" }).error).toBeTruthy();
    expect(validateBasicChatRequest({ ...valid, messages: [] }).error).toBeTruthy();
    expect(validateBasicChatRequest({
      ...valid, messages: [{ role: "system", content: "inject" }, { role: "user", content: "hi" }],
    }).error).toBeTruthy();
    expect(validateBasicChatRequest({
      ...valid, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "yo" }],
    }).error).toBeTruthy();
  });

  it("rejects oversized transcripts and non-data image URLs", () => {
    const many = Array.from({ length: BASIC_CHAT_LIMITS.maxProxyMessages + 1 }, () => (
      { role: "user", content: "hi" }
    ));
    expect(validateBasicChatRequest({ ...valid, messages: many }).error).toBeTruthy();
    expect(validateBasicChatRequest({
      ...valid,
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://169.254.169.254/x" } }] }],
    }).error).toBeTruthy();
    expect(validateBasicChatRequest({
      ...valid,
      messages: [{ role: "user", content: "x".repeat(BASIC_CHAT_LIMITS.maxMessageChars + 1) }],
    }).error).toBeTruthy();
  });

  it("accepts a data-URL image part", () => {
    const result = validateBasicChatRequest({
      ...valid,
      messages: [{ role: "user", content: [
        { type: "text", text: "look" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ] }],
    });
    expect(result.error).toBeUndefined();
    expect(result.messages[0].content).toHaveLength(2);
  });
});

// --- Proxy route: validation + non-SSE upstream handling ---
const mocks = vi.hoisted(() => ({
  getApiKeyById: vi.fn(),
  isKeyExpired: vi.fn(() => false),
  checkDashboardThrottle: vi.fn(),
  enforceKeyAccess: vi.fn(),
  getInternalApiToken: vi.fn(),
  getConsistentMachineId: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getApiKeyById: mocks.getApiKeyById,
  isKeyExpired: mocks.isKeyExpired,
}));
vi.mock("@/lib/auth/dashboardThrottle", () => ({
  checkDashboardThrottle: mocks.checkDashboardThrottle,
}));
vi.mock("@/sse/services/keyAccess.js", () => ({
  enforceKeyAccess: mocks.enforceKeyAccess,
}));
vi.mock("@/lib/auth/internalToken.js", () => ({
  getInternalApiToken: mocks.getInternalApiToken,
}));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));
vi.mock("@/shared/constants/config", () => ({
  UPDATER_CONFIG: { appPort: 3000 },
}));
vi.mock("next/server", () => ({
  NextResponse: {
    json(body, init = {}) {
      return new Response(JSON.stringify(body), {
        status: init.status || 200,
        headers: { "Content-Type": "application/json", ...(init.headers || {}) },
      });
    },
  },
}));

const originalFetch = global.fetch;

function postJson(body) {
  return new Request("http://localhost/api/basic-chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/basic-chat/completions (audit)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkDashboardThrottle.mockReturnValue({ allowed: true, retryAfterSec: 0 });
    mocks.enforceKeyAccess.mockResolvedValue(null);
    mocks.getInternalApiToken.mockResolvedValue("internal-token");
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.getApiKeyById.mockResolvedValue({
      id: "k-active", name: "Active", isActive: true, expiresAt: null,
      access: { restricted: false, allow: [] },
    });
    global.fetch = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("rejects an invalid transcript before touching the key or /v1", async () => {
    const { POST } = await import("../../src/app/api/basic-chat/completions/route.js");
    const res = await POST(postJson({
      keyId: "k-active", model: "oc/x",
      messages: [{ role: "system", content: "inject" }],
    }));
    expect(res.status).toBe(400);
    expect(mocks.getApiKeyById).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("forwards a 200 JSON completion as JSON, not as a fake event stream", async () => {
    const { POST } = await import("../../src/app/api/basic-chat/completions/route.js");
    global.fetch.mockResolvedValue(new Response(
      JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    ));
    const res = await POST(postJson({
      keyId: "k-active", model: "oc/x", messages: [{ role: "user", content: "hi" }],
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect((await res.json()).choices[0].message.content).toBe("ok");
  });

  it("turns a 200 non-SSE non-JSON upstream body into a bounded 502", async () => {
    const { POST } = await import("../../src/app/api/basic-chat/completions/route.js");
    global.fetch.mockResolvedValue(new Response("<html><body>gateway exploded</body></html>", {
      status: 200, headers: { "Content-Type": "text/html" },
    }));
    const res = await POST(postJson({
      keyId: "k-active", model: "oc/x", messages: [{ role: "user", content: "hi" }],
    }));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("gateway exploded");
  });

  it("streams SSE through with anti-buffering headers and a chat-sized throttle", async () => {
    const { POST } = await import("../../src/app/api/basic-chat/completions/route.js");
    global.fetch.mockResolvedValue(new Response("data: {\"choices\":[]}\n\n", {
      status: 200, headers: { "Content-Type": "text/event-stream" },
    }));
    const res = await POST(postJson({
      keyId: "k-active", model: "oc/x", messages: [{ role: "user", content: "hi" }],
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    expect(await res.text()).toContain("data:");
    // Interactive chat, not the 10/min bulk-test throttle.
    expect(mocks.checkDashboardThrottle.mock.calls[0][2]).toBeGreaterThan(10);
  });
});
