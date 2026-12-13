// Model-alias writes: canonical storage { alias: "provider/model" }.
// Pins: validation (slashed/whitespace alias, bare target, non-string,
// bad JSON -> 400 not 500), anti-shadow vs combo/variant, anti-hijack
// re-point, idempotent re-save, PUT /api/models storing the same
// direction as PUT /api/models/alias (it used to invert key/value),
// and GET /api/models resolving the per-model `alias` field by reverse
// lookup (routed target form included).
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/models", () => ({
  getModelAliases: vi.fn(async () => ({})),
  setModelAlias: vi.fn(async () => {}),
  deleteModelAlias: vi.fn(async () => {}),
  getCustomModels: vi.fn(async () => []),
}));
vi.mock("@/lib/localDb", () => ({
  getComboByName: vi.fn(async () => null),
  getInjectVariants: vi.fn(async () => ({})),
}));
vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledModels: vi.fn(async () => ({})),
}));

import { PUT as aliasPut, DELETE as aliasDelete } from "@/app/api/models/alias/route.js";
import { GET as modelsGet, PUT as modelsPut, __resetModelsCache } from "@/app/api/models/route.js";
import { getModelAliases, setModelAlias, deleteModelAlias } from "@/models";
import { getComboByName, getInjectVariants } from "@/lib/localDb";

const req = (body) => ({ json: async () => body, url: "http://x/api/models/alias" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getModelAliases).mockResolvedValue({});
  vi.mocked(getComboByName).mockResolvedValue(null);
  vi.mocked(getInjectVariants).mockResolvedValue({});
  __resetModelsCache();
});

describe("PUT /api/models/alias validation", () => {
  it("stores trimmed alias -> provider/model", async () => {
    const res = await aliasPut(req({ alias: " fast ", model: " ocg/glm-4.7 " }));
    expect(res.status).toBe(200);
    expect(setModelAlias).toHaveBeenCalledWith("fast", "ocg/glm-4.7");
  });

  it.each([
    [{ alias: "a/b", model: "x/y" }, "slashed alias can never resolve"],
    [{ alias: "a b", model: "x/y" }, "whitespace alias"],
    [{ alias: "foo", model: "bar" }, "bare target is not chain-resolved"],
    [{ alias: "foo", model: "/y" }, "empty provider"],
    [{ alias: "foo", model: "x/" }, "empty model"],
    [{ alias: 42, model: "x/y" }, "non-string alias"],
    [{ alias: "foo", model: { provider: "x", model: "y" } }, "non-string model"],
    [null, "null body"],
  ])("rejects %o (%s) with 400 and stores nothing", async (body) => {
    const res = await aliasPut(req(body));
    expect(res.status).toBe(400);
    expect(setModelAlias).not.toHaveBeenCalled();
  });

  it("bad JSON is 400, not 500", async () => {
    const res = await aliasPut({ json: async () => { throw new Error("bad"); }, url: "http://x/" });
    expect(res.status).toBe(400);
  });
});

describe("PUT /api/models/alias anti-shadow / anti-hijack", () => {
  it("new alias named like a combo is 409 (dispatch checks combos first)", async () => {
    vi.mocked(getComboByName).mockResolvedValue({ name: "mycombo" });
    const res = await aliasPut(req({ alias: "mycombo", model: "x/y" }));
    expect(res.status).toBe(409);
    expect(setModelAlias).not.toHaveBeenCalled();
  });

  it("new alias named like a variant is 409 (variants resolve before aliases)", async () => {
    vi.mocked(getInjectVariants).mockResolvedValue({ myvar: { model: "x/y" } });
    const res = await aliasPut(req({ alias: "myvar", model: "x/y" }));
    expect(res.status).toBe(409);
    expect(setModelAlias).not.toHaveBeenCalled();
  });

  it("re-pointing an existing alias at a different model is 409", async () => {
    vi.mocked(getModelAliases).mockResolvedValue({ fast: "ocg/glm-4.7" });
    const res = await aliasPut(req({ alias: "fast", model: "ocg/other" }));
    expect(res.status).toBe(409);
    expect(setModelAlias).not.toHaveBeenCalled();
  });

  it("idempotent re-save of the same alias+model stays 200 (Add Model flow)", async () => {
    vi.mocked(getModelAliases).mockResolvedValue({ "glm-4.7": "ocg/glm-4.7" });
    const res = await aliasPut(req({ alias: "glm-4.7", model: "ocg/glm-4.7" }));
    expect(res.status).toBe(200);
    expect(setModelAlias).toHaveBeenCalledWith("glm-4.7", "ocg/glm-4.7");
  });

  it("re-saving a pre-existing shadowed alias is allowed (variant precedent)", async () => {
    vi.mocked(getModelAliases).mockResolvedValue({ mycombo: "x/y" });
    vi.mocked(getComboByName).mockResolvedValue({ name: "mycombo" });
    const res = await aliasPut(req({ alias: "mycombo", model: "x/y" }));
    expect(res.status).toBe(200);
  });
});

describe("DELETE /api/models/alias", () => {
  it("trims the alias and deletes", async () => {
    const res = await aliasDelete({ url: "http://x/api/models/alias?alias=%20fast%20" });
    expect(res.status).toBe(200);
    expect(deleteModelAlias).toHaveBeenCalledWith("fast");
  });
  it("missing alias is 400", async () => {
    const res = await aliasDelete({ url: "http://x/api/models/alias" });
    expect(res.status).toBe(400);
  });
});

describe("PUT /api/models (same contract, not inverted)", () => {
  it("stores alias -> model, never model -> alias", async () => {
    const res = await modelsPut(req({ alias: "fast", model: "ocg/glm-4.7" }));
    expect(res.status).toBe(200);
    expect(setModelAlias).toHaveBeenCalledWith("fast", "ocg/glm-4.7");
  });
});

describe("GET /api/models alias field (reverse lookup)", () => {
  it("resolves alias stored against the routed target form", async () => {
    vi.mocked(getModelAliases).mockResolvedValue({
      fast: "ocg/claude-haiku-5-5",
      "claude-haiku-5-5": "ocg/claude-haiku-5-5",
    });
    const body = await (await modelsGet()).json();
    const entry = body.models.find((m) => m.fullModel === "opencode-go/claude-haiku-5-5");
    expect(entry).toBeDefined();
    // bare model-id alias preferred over the custom name, deterministically
    expect(entry.alias).toBe("claude-haiku-5-5");
  });

  it("falls back to the model id when no alias points at it", async () => {
    const body = await (await modelsGet()).json();
    const entry = body.models.find((m) => m.fullModel === "opencode-go/claude-haiku-5-5");
    expect(entry.alias).toBe("claude-haiku-5-5");
  });
});
