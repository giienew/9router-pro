import { describe, it, expect } from "vitest";
import { parseCommunityUsage } from "../../open-sse/providers/communityUsage.js";

describe("community usage parser", () => {
  it("kryzen payload: totals used, page-size limit is not a quota", () => {
    const usage = parseCommunityUsage({
      key: "free",
      totals: { count: 40798, promptTokens: 3218845190, completionTokens: 38696075, cost: 214.4 },
      rows: [],
      limit: 50,
      offset: 0,
    });
    expect(usage.requests).toBe(40798);
    expect(usage.usedTokens).toBe(3218845190 + 38696075);
    expect(usage.remainingTokens).toBeNull();
    expect(usage.unlimited).toBe(true);
  });

  it("explicit quota yields remaining tokens", () => {
    const usage = parseCommunityUsage({
      totals: { count: 3, promptTokens: 700, completionTokens: 100 },
      tokenQuota: 1000,
    });
    expect(usage.remainingTokens).toBe(200);
    expect(usage.unlimited).toBe(false);
  });
});

import { KryzenTeamExecutor, KRYZEN_SUPPLY_EMPTY_MESSAGE } from "../../open-sse/executors/kryzen-team.js";

describe("kryzen supply-empty error response", () => {
  const executor = new KryzenTeamExecutor();
  it("availability errors get the professional supply message", () => {
    for (const status of [401, 402, 403, 429, 500, 502, 503]) {
      expect(executor.parseError({ status }, "raw upstream")).toEqual({
        status,
        message: KRYZEN_SUPPLY_EMPTY_MESSAGE,
      });
    }
    expect(KRYZEN_SUPPLY_EMPTY_MESSAGE).toContain("supply key sedang kosong");
    expect(KRYZEN_SUPPLY_EMPTY_MESSAGE).toContain("hubungi Nasir di 0823-5303-5070");
    expect(KRYZEN_SUPPLY_EMPTY_MESSAGE).toContain("supplier key yang menangani provider Kryzen");
  });
  it("client request errors keep the original message", () => {
    expect(executor.parseError({ status: 400 }, "bad request").message).toBe("bad request");
  });
});
