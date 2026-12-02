// B2 (pro.32, ori #5631 / #5622): Kiro CreateResponse (/v1/responses)
// fallback on 429 USER_REQUEST_RATE_EXCEEDED, gated by
// NINEROUTER_KIRO_CREATE_RESPONSE=auto|always|off (default auto), plus the
// Kiro IDE identity (1.4.178 here, current stable — ori pins 1.4.154) sent on
// every call including token refresh.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import {
  buildKiroCreateResponseUrl,
  buildKiroCreateResponseBody,
  buildKiroCreateResponseHeaders,
  transformCreateResponseStreamToSSE,
  KIRO_IDE_ACP_USER_AGENT,
} from "../../open-sse/utils/kiroCreateResponse.js";
import { KiroExecutor } from "../../open-sse/executors/kiro.js";
import { BaseExecutor } from "../../open-sse/executors/base.js";
import { KIRO_IDE_VERSION } from "../../open-sse/config/kiroClient.js";

const mockFetch = vi.mocked(proxyAwareFetch);

function kiroBody() {
  return {
    conversationState: {
      conversationId: "conv-1",
      history: [
        {
          userInputMessage: { content: "first question" },
          assistantResponseMessage: {
            content: "first answer",
            toolUses: [{ toolUseId: "call-h1", name: "read_file", input: { path: "/x" } }],
          },
        },
      ],
      currentMessage: {
        userInputMessage: {
          content: "do the thing",
          modelId: "claude-sonnet-4.5",
          origin: "AI_EDITOR",
          images: [{ format: "png", source: { bytes: "aGVsbG8=" } }],
          userInputMessageContext: {
            toolResults: [{ toolUseId: "call-h1", content: [{ text: "file contents" }] }],
            tools: [
              { toolSpecification: { name: "read_file", description: "read a file", inputSchema: { json: { type: "object", properties: { path: { type: "string" } } } } } },
            ],
          },
        },
      },
    },
    additionalModelRequestFields: {
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    },
    profileArn: "arn:aws:codewhisperer:us-east-1:1:profile/TEST",
  };
}

const CREDENTIALS = {
  accessToken: "tok-123",
  providerSpecificData: { profileArn: "arn:aws:codewhisperer:us-east-1:1:profile/TEST", region: "us-east-1" },
};

async function drainSSE(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6).trim());
}

function crStream(lines) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(`data: ${JSON.stringify(line)}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
}

describe("buildKiroCreateResponseUrl", () => {
  it("defaults to us-east-1 and honours eu-central-1", () => {
    expect(buildKiroCreateResponseUrl()).toBe("https://runtime.us-east-1.kiro.dev/v1/responses");
    expect(buildKiroCreateResponseUrl("eu-central-1")).toBe("https://runtime.eu-central-1.kiro.dev/v1/responses");
  });

  it("never splices an uncovered or malformed region into the hostname", () => {
    expect(buildKiroCreateResponseUrl("us-west-2")).toBe("https://runtime.us-east-1.kiro.dev/v1/responses");
    expect(buildKiroCreateResponseUrl("../../evil")).toBe("https://runtime.us-east-1.kiro.dev/v1/responses");
    expect(buildKiroCreateResponseUrl("")).toBe("https://runtime.us-east-1.kiro.dev/v1/responses");
  });
});

describe("buildKiroCreateResponseBody", () => {
  it("converts history + current turn, tool results, images, tools and reasoning", () => {
    const out = buildKiroCreateResponseBody({ body: kiroBody(), credentials: CREDENTIALS, model: "kr/claude-sonnet-4.5" });
    expect(out.model).toBe("claude-sonnet-4.5");
    expect(out.stream).toBe(true);
    expect(out.origin).toBe("AI_EDITOR");
    expect(out.profileArn).toBe("arn:aws:codewhisperer:us-east-1:1:profile/TEST");
    expect(out.metadata).toEqual({ "kiro:agent_mode": "vibe", "kiro:conversation_id": "conv-1" });
    expect(out.reasoning).toEqual({ type: "adaptive", effort: "high", summary: "summarized" });
    expect(out.tools).toEqual([
      { type: "function", name: "read_file", description: "read a file", parameters: { type: "object", properties: { path: { type: "string" } } } },
    ]);
    // History user turn, history assistant turn + its tool call, then the
    // current turn's tool result, then the current user turn (text + image).
    expect(out.input[0]).toEqual({ role: "user", content: "first question" });
    expect(out.input[1]).toEqual({ role: "assistant", content: "first answer" });
    expect(out.input[2]).toEqual({ type: "function_call", call_id: "call-h1", name: "read_file", arguments: JSON.stringify({ path: "/x" }) });
    expect(out.input[3]).toEqual({ type: "function_call_output", call_id: "call-h1", output: "file contents" });
    expect(out.input[4]).toEqual({
      role: "user",
      content: [
        { type: "input_text", text: "do the thing" },
        { type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" },
      ],
    });
  });

  it("falls back to the translator model and omits empty sections", () => {
    const body = { conversationState: { currentMessage: { userInputMessage: { content: "hi" } } } };
    const out = buildKiroCreateResponseBody({ body, credentials: {}, model: "kr/claude-opus-4.8" });
    expect(out.model).toBe("kr/claude-opus-4.8");
    expect(out.input).toEqual([{ role: "user", content: "hi" }]);
    expect(out).not.toHaveProperty("tools");
    expect(out).not.toHaveProperty("reasoning");
    expect(out).not.toHaveProperty("profileArn");
    expect(out.metadata).toEqual({ "kiro:agent_mode": "vibe" });
  });
});

describe("buildKiroCreateResponseHeaders", () => {
  it("identifies as the current Kiro IDE on the ACP surface", () => {
    expect(KIRO_IDE_ACP_USER_AGENT).toBe(`KiroIDE-${KIRO_IDE_VERSION}-KiroIDE/acp-client`);
    expect(KIRO_IDE_VERSION).toBe("1.4.178");
    const headers = buildKiroCreateResponseHeaders({ credentials: CREDENTIALS, body: kiroBody() });
    expect(headers["User-Agent"]).toBe(KIRO_IDE_ACP_USER_AGENT);
    expect(headers.Authorization).toBe("Bearer tok-123");
    expect(headers["x-amzn-kiro-origin"]).toBe("AI_EDITOR");
    expect(headers["x-amz-sso-bearer"]).toBe("tok-123");
    expect(headers["x-amzn-kiro-profile"]).toBe("arn:aws:codewhisperer:us-east-1:1:profile/TEST");
  });

  it("marks api_key and external_idp token types", () => {
    const apiKey = buildKiroCreateResponseHeaders({ credentials: { apiKey: "k", providerSpecificData: { authMethod: "api_key" } }, body: {} });
    expect(apiKey.TokenType).toBe("API_KEY");
    const idp = buildKiroCreateResponseHeaders({ credentials: { accessToken: "t", providerSpecificData: { authMethod: "external_idp" } }, body: {} });
    expect(idp.TokenType).toBe("EXTERNAL_IDP");
    expect(apiKey["x-amz-sso-bearer"]).toBeUndefined();
  });
});

describe("transformCreateResponseStreamToSSE", () => {
  it("turns text deltas + completed into OpenAI chunks with usage and [DONE]", async () => {
    const stream = transformCreateResponseStreamToSSE(crStream([
      { type: "response.output_text.delta", delta: "Hello " },
      { type: "response.output_text.delta", delta: "world" },
      { type: "response.completed", response: { status: "completed", usage: { input_tokens: 10, output_tokens: 5 } } },
    ]), "claude-sonnet-4.5");
    const lines = await drainSSE(stream);
    expect(lines.at(-1)).toBe("[DONE]");
    const chunks = lines.slice(0, -1).map((l) => JSON.parse(l));
    expect(chunks[0].choices[0].delta).toEqual({ role: "assistant", content: "Hello " });
    expect(chunks[1].choices[0].delta).toEqual({ content: "world" });
    expect(chunks[2].choices[0].finish_reason).toBe("stop");
    expect(chunks[2].usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
  });

  it("streams function calls and finishes with tool_calls", async () => {
    const stream = transformCreateResponseStreamToSSE(crStream([
      { type: "response.output_item.added", item: { type: "function_call", call_id: "call_1", name: "read_file" } },
      { type: "response.function_call_arguments.delta", delta: "{\"path\":" },
      { type: "response.function_call_arguments.delta", delta: "\"/x\"}" },
      { type: "response.output_item.done", item: { type: "function_call", call_id: "call_1", arguments: "{\"path\":\"/x\"}" } },
      { type: "response.completed", response: { status: "completed" } },
    ]), "claude-sonnet-4.5");
    const lines = await drainSSE(stream);
    const chunks = lines.slice(0, -1).map((l) => JSON.parse(l));
    expect(chunks[0].choices[0].delta.tool_calls[0]).toMatchObject({ id: "call_1", function: { name: "read_file", arguments: "" } });
    expect(chunks[1].choices[0].delta.tool_calls[0].function.arguments).toBe("{\"path\":");
    expect(chunks[2].choices[0].delta.tool_calls[0].function.arguments).toBe("\"/x\"}");
    // The done event must not re-emit arguments already streamed.
    expect(chunks).toHaveLength(4);
    expect(chunks[3].choices[0].finish_reason).toBe("tool_calls");
  });

  it("maps max_output_tokens incompletion to length", async () => {
    const stream = transformCreateResponseStreamToSSE(crStream([
      { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } },
    ]), "claude-sonnet-4.5");
    const lines = await drainSSE(stream);
    expect(JSON.parse(lines[0]).choices[0].finish_reason).toBe("length");
  });
});

describe("KiroExecutor CreateResponse fallback (env gate)", () => {
  const log = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  let superSpy;

  function legacy429Result(marker = "USER_REQUEST_RATE_EXCEEDED") {
    return {
      response: new Response(JSON.stringify({ error: { message: `throttled: ${marker}` } }), { status: 429 }),
      url: "https://runtime.us-east-1.kiro.dev/",
      headers: {},
      transformedBody: {},
    };
  }

  function args() {
    return {
      model: "kr/claude-sonnet-4.5",
      body: kiroBody(),
      stream: true,
      credentials: CREDENTIALS,
      log,
      proxyOptions: null,
    };
  }

  function mockCreateResponseOk() {
    mockFetch.mockResolvedValue(
      new Response(crStream([
        { type: "response.output_text.delta", delta: "fallback ok" },
        { type: "response.completed", response: { status: "completed", usage: { input_tokens: 3, output_tokens: 2 } } },
      ]), { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
  }

  beforeEach(() => {
    vi.unstubAllEnvs();
    delete process.env.NINEROUTER_KIRO_CREATE_RESPONSE;
    delete process.env.KIRO_CREATE_RESPONSE;
    mockFetch.mockReset();
    log.debug.mockClear();
    log.warn.mockClear();
    log.error.mockClear();
    superSpy = vi.spyOn(BaseExecutor.prototype, "execute");
  });

  afterEach(() => {
    superSpy.mockRestore();
    vi.unstubAllEnvs();
    delete process.env.NINEROUTER_KIRO_CREATE_RESPONSE;
    delete process.env.KIRO_CREATE_RESPONSE;
  });

  it("falls back to /v1/responses on 429 USER_REQUEST_RATE_EXCEEDED (default auto)", async () => {
    superSpy.mockResolvedValue(legacy429Result());
    mockCreateResponseOk();
    const ex = new KiroExecutor();
    const result = await ex.execute(args());
    expect(result.response.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://runtime.us-east-1.kiro.dev/v1/responses");
    expect(JSON.parse(init.body).model).toBe("claude-sonnet-4.5");
    const text = await result.response.text();
    expect(text).toContain("fallback ok");
    expect(text).toContain("[DONE]");
  });

  it("does not fall back for a 429 without USER_REQUEST_RATE_EXCEEDED", async () => {
    superSpy.mockResolvedValue(legacy429Result("SOME_OTHER_QUOTA"));
    const ex = new KiroExecutor();
    const result = await ex.execute(args());
    expect(result.response.status).toBe(429);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("does not fall back when the gate is off", async () => {
    vi.stubEnv("NINEROUTER_KIRO_CREATE_RESPONSE", "off");
    superSpy.mockResolvedValue(legacy429Result());
    const ex = new KiroExecutor();
    const result = await ex.execute(args());
    expect(result.response.status).toBe(429);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("always mode goes straight to /v1/responses without the legacy call", async () => {
    vi.stubEnv("NINEROUTER_KIRO_CREATE_RESPONSE", "always");
    mockCreateResponseOk();
    const ex = new KiroExecutor();
    const result = await ex.execute(args());
    expect(superSpy).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.response.status).toBe(200);
    const text = await result.response.text();
    expect(text).toContain("fallback ok");
  });
});
