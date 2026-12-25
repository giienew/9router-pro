// Capacity Adapter consistency (owner order 2026-12-25): vision/audio pools
// must behave the same for every provider type — built-in, custom,
// community (Kryzen), passthrough — and a blind member must never close a
// hard-capability request with a 200 that never saw the media.
import { describe, it, expect } from "vitest";
import { augmentModelsWithCapacityAdapter } from "../../open-sse/services/capacityAdapter.js";
import { handleComboChat, detectRequiredCapabilities } from "../../open-sse/services/combo.js";
import { getCapabilitiesForModel, setCustomCapsSource } from "../../open-sse/providers/capabilities.js";

const log = { info: () => {}, warn: () => {}, debug: () => {} };
const json = (status, obj) => new Response(JSON.stringify(obj), {
  status, headers: { "Content-Type": "application/json" },
});
const ok = (text) => json(200, { choices: [{ message: { content: text } }] });
const imageBody = {
  messages: [{ role: "user", content: [
    { type: "text", text: "what is this?" },
    { type: "image_url", image_url: { url: "data:image/png;base64,x" } },
  ] }],
};
const audioBody = {
  messages: [{ role: "user", content: [
    { type: "input_audio", input_audio: { data: "x", format: "wav" } },
  ] }],
};

// Member pool from the original bug report: caps tables judge two of the
// three pool models incapable (custom provider, pattern guesses).
const MEMBER_POOL = [
  "vero/nvidia/nemotron-3.5-super-v1-120b-a12b",
  "vero/deepseek-v4-flash-free",
  "vero/muse-spark-1.1-v1-free",
];
const visionSettings = (models) => ({
  capacityAdapter: { vision: { enabled: true, roundRobin: false, models } },
});
const BLIND = "deepseek/deepseek-chat";
const CAPABLE = "anthropic/claude-sonnet-4.6";

describe("augment: pool always joins, trusted, ordered", () => {
  it("combo of blind members: whole member pool joins first, nothing dropped", () => {
    const out = augmentModelsWithCapacityAdapter(
      [BLIND, "deepseek/deepseek-reasoner"], new Set(["vision"]), visionSettings(MEMBER_POOL),
    );
    expect(out).toEqual([...MEMBER_POOL, BLIND, "deepseek/deepseek-reasoner"]);
  });

  it("judged-vision member present: pool sits behind it, ahead of blind members", () => {
    const out = augmentModelsWithCapacityAdapter(
      [BLIND, CAPABLE], new Set(["vision"]), visionSettings(MEMBER_POOL),
    );
    expect(out).toEqual([CAPABLE, ...MEMBER_POOL, BLIND]);
  });

  it("audio pool does not pollute an image chain and vice versa", () => {
    const settings = { capacityAdapter: {
      vision: { enabled: true, models: ["vero/muse-spark-1.1-v1-free"] },
      audioInput: { enabled: true, models: ["gemini/gemini-2.5-flash"] },
    } };
    expect(augmentModelsWithCapacityAdapter([BLIND], new Set(["vision"]), settings))
      .toEqual(["vero/muse-spark-1.1-v1-free", BLIND]);
    expect(augmentModelsWithCapacityAdapter([BLIND], new Set(["audioInput"]), settings))
      .toEqual(["gemini/gemini-2.5-flash", BLIND]);
  });

  it("disabled pool / text request: untouched", () => {
    const settings = { capacityAdapter: { vision: { enabled: false, models: MEMBER_POOL } } };
    expect(augmentModelsWithCapacityAdapter([BLIND], new Set(["vision"]), settings)).toEqual([BLIND]);
    expect(augmentModelsWithCapacityAdapter([BLIND], new Set(), visionSettings(MEMBER_POOL))).toEqual([BLIND]);
  });
});

describe("handleComboChat: no blind 200 on hard-capability requests", () => {
  async function run({ models, trusted = [], body = imageBody, strategy = "fallback", fail = {} }) {
    const tried = [];
    const res = await handleComboChat({
      body, models, log, comboName: `t-${Math.random()}`,
      comboStrategy: strategy,
      capabilityTrustedModels: trusted,
      handleSingleModel: async (b, m) => {
        tried.push(m);
        return fail[m] ? json(fail[m], { error: { message: `${m} down` } }) : ok(`from ${m}`);
      },
    });
    return { res, tried };
  }

  it("judged-vision member errors -> pool tried before blind member", async () => {
    const models = augmentModelsWithCapacityAdapter([BLIND, CAPABLE], new Set(["vision"]), visionSettings(MEMBER_POOL));
    const { res, tried } = await run({ models, trusted: MEMBER_POOL, fail: { [CAPABLE]: 429 } });
    expect(res.status).toBe(200);
    expect(tried).toEqual([CAPABLE, MEMBER_POOL[0]]);
  });

  it("pool errors are not covered by a blind 200", async () => {
    const models = augmentModelsWithCapacityAdapter([BLIND], new Set(["vision"]), visionSettings(MEMBER_POOL));
    const fail = Object.fromEntries(MEMBER_POOL.map((m) => [m, 429]));
    const { res, tried } = await run({ models, trusted: MEMBER_POOL, fail });
    expect(res.status).toBe(429);
    expect(tried).toEqual(MEMBER_POOL);
    expect(tried).not.toContain(BLIND);
  });

  it("combo 2-3 blind members, every strategy: pool first, blind never runs", async () => {
    for (const strategy of ["fallback", "round-robin", "smart"]) {
      const models = augmentModelsWithCapacityAdapter(
        [BLIND, "deepseek/deepseek-reasoner", "openai/gpt-3.5-turbo"],
        new Set(["vision"]), visionSettings(MEMBER_POOL),
      );
      const { res, tried } = await run({ models, trusted: MEMBER_POOL, strategy });
      expect(res.status).toBe(200);
      expect(tried).toEqual([MEMBER_POOL[0]]);
    }
  });

  it("audio parity: audio pool trusted, blind member skipped", async () => {
    const settings = { capacityAdapter: { audioInput: { enabled: true, models: ["vero/audio-model-x"] } } };
    const models = augmentModelsWithCapacityAdapter([BLIND], new Set(["audioInput"]), settings);
    const { res, tried } = await run({ models, trusted: ["vero/audio-model-x"], body: audioBody });
    expect(res.status).toBe(200);
    expect(tried).toEqual(["vero/audio-model-x"]);
  });

  it("no capable/pool candidate at all: original list still serves (availability)", async () => {
    const { res, tried } = await run({ models: [BLIND] });
    expect(res.status).toBe(200);
    expect(tried).toEqual([BLIND]);
  });

  it("text request: blind members untouched, no dropping", async () => {
    const { res, tried } = await run({
      models: [BLIND, CAPABLE], trusted: MEMBER_POOL,
      body: { messages: [{ role: "user", content: "hi" }] },
    });
    expect(res.status).toBe(200);
    expect(tried).toEqual([BLIND]);
  });
});

describe("provider-type matrix: caps resolution is one path for all", () => {
  it("built-in / community / custom / passthrough judged by the same tables", () => {
    // Built-in registry model with declared vision.
    expect(getCapabilitiesForModel("anthropic", "claude-sonnet-4.6").vision).toBe(true);
    // Community Kryzen lane: no caps declared anywhere -> judged incapable,
    // which is exactly why pool trust (above) must cover it.
    expect(getCapabilitiesForModel("kryzen-team", "subq-savant-1.4-uncensored").vision).toBe(false);
    expect(getCapabilitiesForModel("kryzen", "sb/subq-savant-1.5").vision).toBe(false);
    // Custom provider pattern guess.
    expect(getCapabilitiesForModel("vero", "muse-spark-1.1-v1-free").vision).toBe(true);
    expect(getCapabilitiesForModel("vero", "deepseek-v4-flash-free").vision).toBe(false);
  });

  it("custom provider user-declared caps win over pattern guesses", () => {
    setCustomCapsSource({
      getDeclaredCaps: (provider, model) =>
        provider === "vero" && model === "deepseek-v4-flash-free" ? { vision: true } : null,
    });
    try {
      expect(getCapabilitiesForModel("vero", "deepseek-v4-flash-free").vision).toBe(true);
    } finally {
      setCustomCapsSource(null);
    }
  });

  it("pool from any provider type joins the chain identically", () => {
    const pool = [
      "anthropic/claude-sonnet-4.6",          // built-in
      "kryzen/subq-savant-1.4-uncensored",    // community
      "vero/nvidia/nemotron-3.5-super-v1-120b-a12b", // custom
      "oc/mimo-v2.6-flash-free",              // passthrough/free lane
    ];
    const out = augmentModelsWithCapacityAdapter([BLIND], new Set(["vision"]), visionSettings(pool));
    expect(out).toEqual([...pool, BLIND]);
  });
});

describe("image format detection is consistent across client formats", () => {
  const cases = [
    ["openai image_url", imageBody],
    ["claude image block", { messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: "x" } },
    ] }] }],
    ["responses input_image", { input: [{ role: "user", content: [
      { type: "input_image", image_url: "data:image/png;base64,x" },
    ] }] }],
    ["gemini inlineData", { contents: [{ role: "user", parts: [
      { inlineData: { mimeType: "image/png", data: "x" } },
    ] }] }],
    ["hermes images array", { messages: [{ role: "user", content: "see", images: ["data:image/png;base64,x"] }] }],
    ["openai input_audio", audioBody],
    ["claude tool_result image", { messages: [{ role: "user", content: [
      { type: "tool_result", tool_use_id: "t1", content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: "x" } },
      ] },
    ] }] }],
    ["responses input_audio", { input: [{ role: "user", content: [
      { type: "input_audio", input_audio: { data: "x", format: "wav" } },
    ] }] }],
  ];
  for (const [name, body] of cases) {
    it(name, () => {
      const required = detectRequiredCapabilities(body);
      expect(required.has("vision") || required.has("audioInput")).toBe(true);
    });
  }
});
