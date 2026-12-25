import { describe, it, expect, vi } from "vitest";
import {
  augmentModelsWithCapacityAdapter,
  withCapacityAdapterStripping,
} from "../../open-sse/services/capacityAdapter.js";

// Capacity pools may hold variants (bare custom names). A variant carries no
// caps of its own, so it is judged by its backing model through a resolver
// supplied by the caller. Pool models are user-chosen and trusted: a variant
// whose backing is judged incapable (or unresolvable) still enters the chain
// instead of being silently dropped.
const visionSettings = {
  capacityAdapter: {
    vision: { enabled: true, roundRobin: false, models: ["my-variant"] },
  },
};

const toVision = (m) => (m === "my-variant" ? "openai/gpt-4o" : null);
const toTextOnly = (m) => (m === "my-variant" ? "openai/gpt-3.5-turbo" : null);

describe("capacity adapter with variant pool models", () => {
  it("prepends a variant whose backing model satisfies the capability", () => {
    const out = augmentModelsWithCapacityAdapter(
      ["openai/gpt-3.5-turbo"],
      ["vision"],
      visionSettings,
      toVision,
    );
    expect(out).toEqual(["my-variant", "openai/gpt-3.5-turbo"]);
  });

  it("keeps the bare variant without a resolver (pool is user-trusted)", () => {
    const out = augmentModelsWithCapacityAdapter(
      ["openai/gpt-3.5-turbo"],
      ["vision"],
      visionSettings,
    );
    expect(out).toEqual(["my-variant", "openai/gpt-3.5-turbo"]);
  });

  it("keeps a variant whose backing model lacks the capability, with a log", () => {
    const warnings = [];
    const out = augmentModelsWithCapacityAdapter(
      ["openai/gpt-3.5-turbo"],
      ["vision"],
      visionSettings,
      toTextOnly,
      { warn: (tag, msg) => warnings.push(msg) },
    );
    expect(out).toEqual(["my-variant", "openai/gpt-3.5-turbo"]);
    expect(warnings.some((m) => m.includes("my-variant"))).toBe(true);
  });

  it("pool joins behind a capable original, ahead of incapable ones", () => {
    const out = augmentModelsWithCapacityAdapter(
      ["openai/gpt-3.5-turbo", "openai/gpt-4o"],
      ["vision"],
      visionSettings,
      toVision,
    );
    expect(out).toEqual(["openai/gpt-4o", "my-variant", "openai/gpt-3.5-turbo"]);
  });

  it("stripping trims by the backing model's window, not the generic default", () => {
    // Adapter stripping always keeps head + tail, but the head shrinks
    // further when the window is small: ~300k chars of history exceed the
    // gpt-3.5-turbo budget (~52k) yet fit the generic bare-name budget
    // (~640k), so only the resolved path drops a head turn.
    const filler = "x".repeat(10000);
    const messages = [{ role: "system", content: "sys" }];
    for (let i = 0; i < 30; i++) {
      messages.push({ role: i % 2 ? "user" : "assistant", content: filler });
    }
    messages.push({ role: "user", content: "final question" });
    const seen = [];
    const handler = vi.fn((body) => { seen.push(body); return "ok"; });

    const wrapped = withCapacityAdapterStripping(handler, ["my-variant"], toTextOnly);
    wrapped({ messages: [...messages] }, "my-variant");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(seen[0].messages.at(-1).content).toBe("final question");

    const unwrapped = withCapacityAdapterStripping(handler, ["my-variant"]);
    handler.mockClear();
    unwrapped({ messages: [...messages] }, "my-variant");
    expect(seen[1].messages.at(-1).content).toBe("final question");
    expect(seen[0].messages.length).toBeLessThan(seen[1].messages.length);
  });
});
