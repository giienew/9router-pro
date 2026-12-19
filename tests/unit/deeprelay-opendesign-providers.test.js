// 9Router Pro — pro.32 B4: DeepRelay + OpenDesign Go providers.
// Registry entries, live-model seeds, quota parsers (mocked HTTP).
// Verification evidence for the seeds lives in the registry files:
//   DeepRelay: live GET /v1/models 200 on 2026-12-02 (20 chat models);
//   OpenDesign Go: catalogue read from the Go model table on 2026-11-11
//   (34 models, ori v0.6.3 registry) — supersedes the pro.32 magpie seed.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import REGISTRY from "../../open-sse/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MODELS } from "../../open-sse/providers/index.js";
import { parseModel, resolveProviderAlias } from "../../open-sse/services/model.js";
import { USAGE_APIKEY_PROVIDERS } from "../../src/shared/constants/providers.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { getDeeprelayUsage } from "../../open-sse/services/usage/deeprelay.js";
import {
  getOpenDesignUsage,
  parseCredit,
  creditPercent,
  formatCredits,
  windowName,
} from "../../open-sse/services/usage/opendesign.js";

const { proxyAwareFetch } = vi.hoisted(() => ({ proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch }));

function jsonResponse(status, data) {
  // text() included: the usage parsers read the error body via response.text()
  // on non-2xx, exactly like a real fetch Response.
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

describe("DeepRelay provider", () => {
  const entry = REGISTRY.find((c) => c.id === "deeprelay");

  it("is registered as an OpenAI-compatible apikey provider", () => {
    expect(entry).toBeDefined();
    expect(entry.category).toBe("apikey");
    expect(entry.authType).toBe("apikey");
    expect(entry.transport.baseUrl).toBe("https://api.deeprelay.ai/v1/chat/completions");
    expect(entry.transport.validateUrl).toBe("https://api.deeprelay.ai/v1/models");
    expect(entry.modelsFetcher).toEqual({
      url: "https://api.deeprelay.ai/v1/models?modality=chat",
      type: "openai",
    });
    expect(entry.passthroughModels).toBe(true);
    expect(entry.features).toEqual({ usage: true, usageApikey: true });
    expect(PROVIDERS.deeprelay.baseUrl).toBe("https://api.deeprelay.ai/v1/chat/completions");
    expect(PROVIDERS.deeprelay.usage.subscriptionUrl).toBe(
      "https://api.deeprelay.ai/v1/billing/subscription",
    );
    expect(PROVIDERS.deeprelay.usage.balanceUrl).toBe(
      "https://api.deeprelay.ai/v1/billing/balance",
    );
    expect(USAGE_APIKEY_PROVIDERS).toContain("deeprelay");
  });

  it("seeds the 20 chat models from the live 2026-12-02 catalogue", () => {
    const models = PROVIDER_MODELS.deeprelay;
    expect(models).toHaveLength(20);
    const ids = models.map((m) => m.id);
    for (const id of [
      "deepseek-v4-pro",
      "deepseek-v4.1-flash",
      "deepseek-v4.1-flash-1017-fast",
      "muse-glimmer-30b",
      "muse-spark-open-816b-a42b",
      "minimax-m3.1-flash",
      "kimi-k3",
      "kimi-k3.1-pro",
      "gpt-oss-120b",
      "qwen3.5-9b",
      "qwen3.6-plus",
      "qwen3.7-max",
      "qwen3.7-plus",
      "qwen3.8-flash",
      "qwen3.8-max",
      "qwen4-max",
      "glm-5.2",
      "glm-5.3",
      "glm-5.3-flash",
      "glm-5.4",
    ]) {
      expect(ids).toContain(id);
    }
  });

  it("resolves deeprelay/<model> through parseModel + alias", () => {
    expect(parseModel("deeprelay/kimi-k3")).toEqual({
      provider: "deeprelay",
      model: "kimi-k3",
      isAlias: false,
      providerAlias: "deeprelay",
    });
    expect(resolveProviderAlias("dr")).toBe("deeprelay");
  });
});

describe("OpenDesign Go provider", () => {
  const entry = REGISTRY.find((c) => c.id === "opendesign-go");

  it("is registered as an OpenAI-compatible apikey provider on amr-link", () => {
    expect(entry).toBeDefined();
    expect(entry.category).toBe("apikey");
    expect(entry.authType).toBe("apikey");
    expect(entry.alias).toBe("opendesign");
    expect(entry.transport.baseUrl).toBe("https://amr-link.open-design.ai/v1/chat/completions");
    expect(entry.transport.validateUrl).toBe("https://amr-link.open-design.ai/v1/models");
    expect(entry.modelsFetcher).toEqual({
      url: "https://amr-link.open-design.ai/v1/models",
      type: "openai",
    });
    expect(entry.passthroughModels).toBe(true);
    expect(entry.features).toEqual({ usage: true, usageApikey: true });
    expect(PROVIDERS["opendesign-go"].baseUrl).toBe(
      "https://amr-link.open-design.ai/v1/chat/completions",
    );
    expect(USAGE_APIKEY_PROVIDERS).toContain("opendesign-go");
  });

  it("seeds the 34 models from the Go catalogue table", () => {
    const models = PROVIDER_MODELS.opendesign;
    expect(models).toHaveLength(34);
    const ids = models.map((m) => m.id);
    for (const id of [
      "claude-fable-5",
      "claude-fable-5.1",
      "claude-haiku-5.5",
      "claude-opus-4.8",
      "claude-opus-5",
      "claude-opus-5.5",
      "claude-sonnet-5",
      "claude-sonnet-5.5",
      "deepseek-v4-flash",
      "deepseek-v4-flash-vision-exp",
      "deepseek-v4-pro",
      "deepseek-v4.1-flash",
      "deepseek-v4.1-flash-eco",
      "gemini-3.7-flash",
      "gemini-3.8-flash",
      "glm-5.2",
      "glm-5.3-flash",
      "glm-5.3-flashx",
      "gpt-5.6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-6-astra",
      "gpt-6-luna",
      "gpt-6-sol",
      "gpt-6.1-sol",
      "grok-4.5",
      "grok-4.6",
      "grok-4.7",
      "hy4-preview",
      "kimi-k2.7-code",
      "kimi-k3",
      "mimo-v2.6-flash",
      "mimo-v2.6-pro",
      "qwen3.7-max",
    ]) {
      expect(ids).toContain(id);
    }
  });

  it("resolves opendesign/<model> through parseModel + alias", () => {
    expect(parseModel("opendesign/glm-5.3-flash").provider).toBe("opendesign-go");
    expect(parseModel("opendesign/glm-5.3-flash").model).toBe("glm-5.3-flash");
    expect(resolveProviderAlias("opendesign")).toBe("opendesign-go");
  });
});

describe("getDeeprelayUsage", () => {
  beforeEach(() => proxyAwareFetch.mockReset());
  afterEach(() => proxyAwareFetch.mockReset());

  const subscription = {
    plan: { key: "flat", name: "Base" },
    quota: {
      input_tokens_monthly: 1000000,
      output_tokens_monthly: 500000,
      weekly_input_tokens: 250000,
      weekly_output_tokens: 125000,
      searches_monthly: 100,
      max_usage_micro_cents: 500000000,
    },
    usage: {
      weighted_input_tokens: 250000,
      weighted_output_tokens: 100000,
      weekly_weighted_input_tokens: 50000,
      weekly_weighted_output_tokens: 25000,
      searches: 10,
      cost_micro_cents: 50000000,
      period_end: "2026-12-31T00:00:00Z",
      week_resets_at: "2026-12-07T00:00:00Z",
    },
    current_period_end: "2026-12-31T00:00:00Z",
  };
  const balance = { balance_cents: 1234, balance_dollars: 12.34, burn_cents_per_hour: 42 };

  it("maps monthly + weekly pools, searches, cost and wallet balance", async () => {
    proxyAwareFetch.mockImplementation(async (url) =>
      String(url).includes("/billing/balance")
        ? jsonResponse(200, balance)
        : jsonResponse(200, subscription),
    );
    const out = await getDeeprelayUsage("dr-key");
    expect(out.plan).toBe("DeepRelay Base");
    expect(out.quotas["Monthly input"].used).toBe(25);
    expect(out.quotas["Monthly input"].remainingPercentage).toBe(75);
    expect(out.quotas["Monthly input"].resetAt).toBe("2026-12-31T00:00:00.000Z");
    expect(out.quotas["Monthly output"].used).toBe(20);
    expect(out.quotas["Weekly input"].used).toBe(20);
    expect(out.quotas["Weekly input"].resetAt).toBe("2026-12-07T00:00:00.000Z");
    expect(out.quotas["Weekly output"].used).toBe(20);
    expect(out.quotas["Web searches"].used).toBe(10);
    expect(out.quotas["Metered cost"].used).toBe(10);
    expect(out.quotas["Wallet balance"].total).toBe(12.34);
    expect(out.quotas["Wallet balance"].isCreditBalance).toBe(true);
    expect(out.quotas["Wallet balance"].currency).toBe("USD");
    expect(out.quotas["Wallet balance"].message).toBe("Burning $0.42/hour");
  });

  it("401 → auth message; 403 → billing:read scope message", async () => {
    proxyAwareFetch.mockResolvedValue(jsonResponse(401, { error: "unauthorized" }));
    expect((await getDeeprelayUsage("bad")).message).toMatch(/authentication failed/i);
    proxyAwareFetch.mockResolvedValue(jsonResponse(403, { error: "forbidden" }));
    expect((await getDeeprelayUsage("no-scope")).message).toMatch(/billing:read/);
  });

  it("missing key → message, never a throw", async () => {
    expect((await getDeeprelayUsage(null)).message).toMatch(/not available/);
    expect((await getDeeprelayUsage("  ")).message).toMatch(/not available/);
  });

  it("is reachable through getUsageForProvider", async () => {
    proxyAwareFetch.mockImplementation(async (url) =>
      String(url).includes("/billing/balance")
        ? jsonResponse(200, balance)
        : jsonResponse(200, subscription),
    );
    const out = await getUsageForProvider({ provider: "deeprelay", apiKey: "dr-key" });
    expect(out.plan).toBe("DeepRelay Base");
    expect(out.quotas["Monthly input"].used).toBe(25);
  });
});

describe("OpenDesign credit math", () => {
  it("parseCredit handles strings, numbers and rejects junk", () => {
    expect(parseCredit("9007199254740993")).toBe(9007199254740993n);
    expect(parseCredit(42)).toBe(42n);
    expect(parseCredit("12.5")).toBe(null);
    expect(parseCredit("abc")).toBe(null);
    expect(parseCredit(null)).toBe(null);
  });

  it("creditPercent is exact past 2^53 (BigInt, not Number)", () => {
    // 50% of a limit Number() cannot represent exactly.
    expect(creditPercent("9007199254740993", "18014398509481986")).toBe(50);
    expect(creditPercent("250", "1000")).toBe(25);
    expect(creditPercent("1", "3")).toBe(33.3);
    expect(creditPercent("5", "0")).toBe(null);
  });

  it("formatCredits shortens like the vendor card", () => {
    expect(formatCredits("9999")).toBe("9999");
    expect(formatCredits("25000")).toBe("25k");
    expect(formatCredits("1500000")).toBe("1.5M");
  });

  it("windowName names 5h / 7d windows", () => {
    expect(windowName(5 * 3600)).toBe("5 hours");
    expect(windowName(7 * 24 * 3600)).toBe("7 days");
    expect(windowName(3600)).toBe("1 hour");
    expect(windowName(0)).toBe("Allowance");
  });
});

describe("getOpenDesignUsage", () => {
  beforeEach(() => proxyAwareFetch.mockReset());
  afterEach(() => proxyAwareFetch.mockReset());

  // Ori control-plane shape, live-probed 2026-11-12 (see usage/opendesign.js):
  // GET /workspaces → { items: [{ workspaceId }] }; preflight + wallet echo the
  // workspaceId (mismatch = another account's spend, rejected) and balanceUsd
  // is a decimal string.
  const workspaces = { items: [{ workspaceId: "ws-1" }] };
  const preflight = {
    workspaceId: "ws-1",
    balanceUsd: "4.5000",
    codingPlan: {
      eligible: true,
      tier: "go",
      windows: [
        { usedCredits: "2500", limitCredits: "10000", durationSeconds: 5 * 3600, resetsAt: "2026-12-02T17:00:00Z" },
        { usedCredits: 7000, limitCredits: 10000, durationSeconds: 7 * 24 * 3600, resetsAt: "2026-12-09T00:00:00Z" },
      ],
    },
  };
  const wallet = { workspaceId: "ws-1", balanceUsd: "4.5000" };

  function route(url) {
    const u = String(url);
    if (u.includes("/billing/preflight")) return jsonResponse(200, preflight);
    if (u.includes("/wallet/balance")) return jsonResponse(200, wallet);
    if (u.endsWith("/workspaces")) return jsonResponse(200, workspaces);
    return jsonResponse(404, {});
  }

  it("maps 5h + 7d windows (BigInt credits) and the wallet balance", async () => {
    proxyAwareFetch.mockImplementation(async (url) => route(url));
    const out = await getOpenDesignUsage("vela_ctrl_x");
    expect(out.plan).toBe("OpenDesign Go");
    expect(out.quotas["Session (5h)"].used).toBe(2500);
    expect(out.quotas["Session (5h)"].total).toBe(10000);
    expect(out.quotas["Session (5h)"].remainingPercentage).toBe(75);
    expect(out.quotas["Weekly (7d)"].used).toBe(7000);
    expect(out.quotas["Weekly (7d)"].remainingPercentage).toBe(30);
    expect(out.quotas["Balance ($)"].total).toBe(4.5);
    expect(out.quotas["Balance ($)"].used).toBe(0);
    expect(out.quotas["Balance ($)"].remainingPercentage).toBe(100);
    expect(out.quotas["Balance ($)"].unit).toBe("USD");
  });

  it("sk-amr model key → honest control-key message, not a fake allowance", async () => {
    proxyAwareFetch.mockResolvedValue(jsonResponse(401, { error: "unauthorized" }));
    const out = await getOpenDesignUsage("sk-amr-x");
    expect(out.message).toMatch(/vela_ctrl/);
    expect(out.quotas).toBeUndefined();
  });

  it("ineligible plan → wallet-only quotas, no window rows", async () => {
    proxyAwareFetch.mockImplementation(async (url) => {
      if (String(url).includes("/billing/preflight")) {
        return jsonResponse(200, {
          workspaceId: "ws-1",
          balanceUsd: "4.5000",
          codingPlan: { eligible: false, windows: [] },
        });
      }
      return route(url);
    });
    const out = await getOpenDesignUsage("vela_ctrl_x");
    expect(out.plan).toBe("OpenDesign Go");
    expect(out.quotas["Session (5h)"]).toBeUndefined();
    expect(out.quotas["Weekly (7d)"]).toBeUndefined();
    expect(out.quotas["Balance ($)"].total).toBe(4.5);
  });

  it("is reachable through getUsageForProvider", async () => {
    proxyAwareFetch.mockImplementation(async (url) => route(url));
    const out = await getUsageForProvider({ provider: "opendesign-go", apiKey: "vela_ctrl_x" });
    expect(out.plan).toBe("OpenDesign Go");
    expect(out.quotas["Session (5h)"].used).toBe(2500);
  });
});
