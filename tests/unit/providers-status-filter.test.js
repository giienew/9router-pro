import { describe, expect, it } from "vitest";
import {
  STATUS_FILTER_OPTIONS,
  getConnectionStatus,
  matchesStatusFilter,
} from "@/app/(dashboard)/dashboard/providers/utils.js";

describe("providers status filter", () => {
  it("exposes all/active/error/cooldown/inactive/none options", () => {
    expect(STATUS_FILTER_OPTIONS.map((o) => o.value)).toEqual([
      "all",
      "active",
      "error",
      "cooldown",
      "inactive",
      "none",
    ]);
  });

  it("matches error on the summary error counter, even while active", () => {
    const stats = { total: 3, connected: 2, error: 1, allDisabled: false };
    expect(matchesStatusFilter("error", stats)).toBe(true);
    expect(matchesStatusFilter("active", stats)).toBe(true);
    expect(matchesStatusFilter("error", { total: 2, error: 0 })).toBe(false);
    expect(matchesStatusFilter("error", null)).toBe(false);
  });

  it("matches cooldown from a summary counter or an open/half-open breaker", () => {
    expect(matchesStatusFilter("cooldown", { total: 1, cooldown: 2 })).toBe(true);
    expect(matchesStatusFilter("cooldown", { total: 1, cooling: 1 })).toBe(true);
    expect(
      matchesStatusFilter("cooldown", { total: 1, breaker: { state: "open" } }),
    ).toBe(true);
    expect(
      matchesStatusFilter("cooldown", { total: 1, breaker: { state: "half-open" } }),
    ).toBe(true);
    expect(
      matchesStatusFilter("cooldown", { total: 1, breaker: { state: "closed" } }),
    ).toBe(false);
    expect(matchesStatusFilter("cooldown", { total: 1 })).toBe(false);
  });

  it("classifies a provider with no connections as none", () => {
    expect(getConnectionStatus({ total: 0, allDisabled: false })).toBe("none");
  });

  it("classifies a provider whose only connections are disabled as inactive", () => {
    expect(getConnectionStatus({ total: 2, allDisabled: true })).toBe(
      "inactive",
    );
  });

  it("classifies a provider with at least one enabled connection as active", () => {
    expect(getConnectionStatus({ total: 1, allDisabled: false })).toBe(
      "active",
    );
  });

  it("treats noAuth providers as active even with no stored connection", () => {
    expect(getConnectionStatus({ total: 0, allDisabled: false }, true)).toBe(
      "active",
    );
  });

  it("matchesStatusFilter always passes for 'all'", () => {
    expect(matchesStatusFilter("all", { total: 0, allDisabled: false })).toBe(
      true,
    );
  });

  it("matchesStatusFilter compares against the derived status", () => {
    const disabledStats = { total: 3, allDisabled: true };
    expect(matchesStatusFilter("inactive", disabledStats)).toBe(true);
    expect(matchesStatusFilter("active", disabledStats)).toBe(false);
    expect(matchesStatusFilter("none", disabledStats)).toBe(false);
  });
});
