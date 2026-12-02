import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { getMistralUsage } from "../../open-sse/services/usage/mistral.js";
import {
  USAGE_APIKEY_PROVIDERS,
  USAGE_SUPPORTED_PROVIDERS,
} from "../../src/shared/constants/providers.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const SUBSCRIPTION_URL = "https://api.mistral.ai/v1/billing/subscription";
const BUDGET_URL = "https://api.mistral.ai/v1/billing/budget";
const RESET_AT = "2026-12-01T00:00:00.000Z";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function subscriptionResponse(overrides = {}) {
  return jsonResponse({
    plan_name: "Pro",
    payg_enabled: false,
    vibe_payg_enabled: false,
    ...overrides,
  });
}

function budgetResponse(overrides = {}) {
  return jsonResponse({
    vibe_budget: {
      usage_percentage: 25,
      initial_budget: 50,
      currency: "USD",
      reset_at: RESET_AT,
      payg_enabled: false,
    },
    api_budget: {
      usage_percentage: 10,
      initial_budget: 100,
      currency: "USD",
      reset_at: RESET_AT,
      payg_enabled: false,
    },
    ...overrides,
  });
}

describe("Mistral registry usage flags", () => {
  it("is listed for the quota dashboard (OAuth and API key)", () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("mistral");
    expect(USAGE_APIKEY_PROVIDERS).toContain("mistral");
  });
});

describe("getUsageForProvider(mistral)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("fetches subscription + budget and normalizes both meters", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(subscriptionResponse())
      .mockResolvedValueOnce(budgetResponse());

    const usage = await getUsageForProvider({
      provider: "mistral",
      apiKey: "mistral-key-1",
    });

    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
    expect(proxyAwareFetch).toHaveBeenCalledWith(
      SUBSCRIPTION_URL,
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer mistral-key-1" }),
      }),
      null,
    );
    expect(proxyAwareFetch).toHaveBeenCalledWith(
      BUDGET_URL,
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Authorization: "Bearer mistral-key-1" }),
      }),
      null,
    );
    expect(usage).toEqual({
      plan: "Pro",
      quotas: {
        Vibe: {
          used: 12.5,
          total: 50,
          remainingPercentage: 75,
          resetAt: RESET_AT,
          unit: "USD",
          currency: "USD",
        },
        "Studio/API": {
          used: 10,
          total: 100,
          remainingPercentage: 90,
          resetAt: RESET_AT,
          unit: "USD",
          currency: "USD",
        },
      },
    });
    // Never an absolute `remaining`: the quota table reads it as a percent.
    expect(usage.quotas.Vibe.remaining).toBeUndefined();
    expect(usage.quotas["Studio/API"].remaining).toBeUndefined();
  });

  it("accepts the OAuth-minted key from accessToken", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(subscriptionResponse())
      .mockResolvedValueOnce(budgetResponse());

    const usage = await getUsageForProvider({
      provider: "mistral",
      authType: "oauth",
      accessToken: "mistral-vibe-key",
    });

    expect(proxyAwareFetch).toHaveBeenCalledWith(
      SUBSCRIPTION_URL,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer mistral-vibe-key" }),
      }),
      null,
    );
    expect(usage.plan).toBe("Pro");
    expect(Object.keys(usage.quotas)).toEqual(["Vibe", "Studio/API"]);
  });

  it("reports a missing key without fetching", async () => {
    const missing = await getUsageForProvider({ provider: "mistral" });
    expect(missing.message).toMatch(/api key/i);
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("reports rejected credentials", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401));

    const usage = await getUsageForProvider({ provider: "mistral", apiKey: "bad" });
    expect(usage.message).toMatch(/authentication failed/i);
  });

  it("keeps the meters when the subscription read fails", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ error: "boom" }, 500))
      .mockResolvedValueOnce(budgetResponse());

    const usage = await getUsageForProvider({ provider: "mistral", apiKey: "k" });
    expect(usage.plan).toBeUndefined();
    expect(usage.quotas.Vibe.used).toBe(12.5);
    expect(usage.quotas["Studio/API"].used).toBe(10);
  });

  it("reports a budget response without valid meters", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(subscriptionResponse())
      .mockResolvedValueOnce(jsonResponse({ vibe_budget: {}, api_budget: null }));

    const usage = await getUsageForProvider({ provider: "mistral", apiKey: "k" });
    expect(usage.plan).toBe("Pro");
    expect(usage.quotas).toBeUndefined();
    expect(usage.message).toMatch(/valid quota data/i);
  });

  it("coerces string percentages and budgets", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(subscriptionResponse())
      .mockResolvedValueOnce(
        jsonResponse({
          vibe_budget: {
            usage_percentage: "40",
            initial_budget: "20",
            currency: "eur",
            reset_at: RESET_AT,
          },
          api_budget: null,
        }),
      );

    const usage = await getUsageForProvider({ provider: "mistral", apiKey: "k" });
    expect(usage.quotas.Vibe).toEqual({
      used: 8,
      total: 20,
      remainingPercentage: 60,
      resetAt: RESET_AT,
      unit: "EUR",
      currency: "EUR",
    });
    expect(usage.quotas["Studio/API"]).toBeUndefined();
  });

  it("falls back to a percent scale when the budget total is missing", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(subscriptionResponse({ plan_name: "Free" }))
      .mockResolvedValueOnce(
        jsonResponse({
          vibe_budget: { usage_percentage: 30, currency: "USD", reset_at: RESET_AT },
          api_budget: null,
        }),
      );

    const usage = await getUsageForProvider({ provider: "mistral", apiKey: "k" });
    expect(usage.plan).toBe("Free");
    expect(usage.quotas.Vibe).toEqual({
      used: 30,
      total: 100,
      remainingPercentage: 70,
      resetAt: RESET_AT,
      unit: "USD",
      currency: "USD",
    });
  });

  it("reports upstream and network failures", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 500))
      .mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 500));
    const upstream = await getUsageForProvider({ provider: "mistral", apiKey: "k" });
    expect(upstream.message).toContain("500");

    proxyAwareFetch.mockRejectedValueOnce(new Error("socket closed"));
    proxyAwareFetch.mockRejectedValueOnce(new Error("socket closed"));
    const network = await getUsageForProvider({ provider: "mistral", apiKey: "k" });
    expect(network.message).toContain("socket closed");
  });
});

describe("parseQuotaData(mistral)", () => {
  it("forwards percent rows with currency and never an absolute remaining", () => {
    const rows = parseQuotaData("mistral", {
      plan: "Pro",
      quotas: {
        Vibe: {
          used: 12.5,
          total: 50,
          remainingPercentage: 75,
          resetAt: RESET_AT,
          unit: "USD",
          currency: "USD",
        },
        "Studio/API": {
          used: 10,
          total: 100,
          remainingPercentage: 90,
          resetAt: RESET_AT,
          unit: "USD",
          currency: "USD",
        },
      },
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      name: "Vibe",
      used: 12.5,
      total: 50,
      resetAt: RESET_AT,
      remainingPercentage: 75,
      currency: "USD",
      unit: "USD",
    });
    expect(rows[1].name).toBe("Studio/API");
    expect(rows[1].remainingPercentage).toBe(90);
    expect(rows.every((r) => r.remaining === undefined)).toBe(true);
  });

  it("returns no rows for missing quotas", () => {
    expect(parseQuotaData("mistral", { plan: "Pro" })).toEqual([]);
    expect(parseQuotaData("mistral", null)).toEqual([]);
  });
});

describe("getMistralUsage direct", () => {
  beforeEach(() => vi.clearAllMocks());

  it("is the same handler the dispatcher calls", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(subscriptionResponse())
      .mockResolvedValueOnce(budgetResponse());
    const usage = await getMistralUsage("k");
    expect(usage.plan).toBe("Pro");
    expect(Object.keys(usage.quotas)).toEqual(["Vibe", "Studio/API"]);
  });
});
