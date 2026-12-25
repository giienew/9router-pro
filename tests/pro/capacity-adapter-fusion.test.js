// Fusion + capacity adapter: an image/audio fusion request must panel and
// judge with capable/trusted pool models, never blind members. Text fusion
// keeps the exact old panel.
import { describe, it, expect, vi } from "vitest";

const captured = vi.hoisted(() => ({ combo: null, fusion: null }));
vi.mock("../../open-sse/services/combo.js", () => ({
  handleComboChat: async (opts) => { captured.combo = opts; return "combo"; },
  handleFusionChat: async (opts) => { captured.fusion = opts; return "fusion"; },
}));

const { dispatchCombo } = await import("../../src/sse/services/comboDispatch.js");

const log = { info: () => {}, warn: () => {}, debug: () => {} };
const BLIND = "deepseek/deepseek-chat";
const BLIND2 = "deepseek/deepseek-reasoner";
const CAPABLE = "anthropic/claude-sonnet-4.6";
const POOL = ["vero/nvidia/nemotron-3.5-super-v1-120b-a12b", "vero/muse-spark-1.1-v1-free"];

async function run({ comboModels, required, judgeModel, pool = POOL }) {
  captured.fusion = null;
  const seen = [];
  await dispatchCombo({
    body: { messages: [{ role: "user", content: "hi" }] },
    comboName: "fus",
    comboModels,
    settings: {
      comboStrategies: { fus: { fallbackStrategy: "fusion", judgeModel } },
      capacityAdapter: {
        vision: { enabled: true, models: pool },
        audioInput: { enabled: true, models: ["vero/audio-model-x"] },
      },
    },
    apiKey: null,
    keyAccess: null,
    requiredCapabilities: new Set(required),
    variants: {},
    clientRawRequest: null,
    request: null,
    log,
    sessionId: null,
    handleSingleModel: async (...args) => { seen.push(args); return new Response("ok"); },
    getCapacityConnections: async () => ({}),
  });
  return { fusion: captured.fusion, seen };
}

describe("fusion capacity adapter", () => {
  it("image request, blind combo: panel is the pool, judge is pool head", async () => {
    const { fusion } = await run({ comboModels: [BLIND, BLIND2], required: ["vision"] });
    expect(fusion.models).toEqual(POOL);
    expect(fusion.judgeModel).toBe(POOL[0]);
  });

  it("image request, capable member + blind judge configured: judge replaced", async () => {
    const { fusion } = await run({
      comboModels: [BLIND, CAPABLE], required: ["vision"], judgeModel: BLIND,
    });
    expect(fusion.models).toEqual([CAPABLE, ...POOL]);
    expect(fusion.judgeModel).toBe(CAPABLE);
  });

  it("image request, capable judge configured: judge kept", async () => {
    const { fusion } = await run({
      comboModels: [BLIND, CAPABLE], required: ["vision"], judgeModel: CAPABLE,
    });
    expect(fusion.judgeModel).toBe(CAPABLE);
  });

  it("audio request: audio pool panels, vision pool does not leak in", async () => {
    const { fusion } = await run({ comboModels: [BLIND, BLIND2], required: ["audioInput"] });
    expect(fusion.models).toEqual(["vero/audio-model-x"]);
    expect(fusion.judgeModel).toBe("vero/audio-model-x");
  });

  it("text fusion unchanged: original panel, configured judge", async () => {
    const { fusion } = await run({
      comboModels: [BLIND, BLIND2], required: [], judgeModel: BLIND2,
    });
    expect(fusion.models).toEqual([BLIND, BLIND2]);
    expect(fusion.judgeModel).toBe(BLIND2);
  });

  it("pool attempt carries trusted capabilities to the single-model runner", async () => {
    const { fusion, seen } = await run({ comboModels: [BLIND, BLIND2], required: ["vision"] });
    await fusion.handleSingleModel({ messages: [] }, POOL[0], true, null);
    expect(seen[0][1]).toBe(POOL[0]);
    expect(seen[0][12]).toEqual(["vision"]);
  });
});
