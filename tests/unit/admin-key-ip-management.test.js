import { describe, it, expect } from "vitest";
import { isBlockableIp, aggregateSpamRanking } from "@/shared/utils/clientMeta.js";

describe("IP blocklist safety", () => {
  it("never blocks private, loopback, CGNAT/Tailscale or link-local", () => {
    for (const ip of ["127.0.0.1","10.0.0.5","172.16.1.2","192.168.1.10","169.254.1.1","100.119.54.61","::1","fe80::1","fd00::1","unknown"]) {
      expect(isBlockableIp(ip), ip).toBe(false);
    }
  });
  it("blocks public IPs", () => {
    expect(isBlockableIp("203.0.113.7")).toBe(true);
    expect(isBlockableIp("8.8.8.8")).toBe(true);
  });
});

describe("spam aggregation cross-refs", () => {
  it("byIp carries keys, byKey carries ips, tokens and cost", () => {
    const r = aggregateSpamRanking([
      { clientIp: "203.0.113.7", country: "ID", apiKeyMasked: "sk-abc***wxyz", status: "ok", timestamp: "2026-12-13T10:00:00Z", tokens: 100, cost: 0.01 },
      { clientIp: "203.0.113.7", country: "ID", apiKeyMasked: "sk-abc***wxyz", status: "429", timestamp: "2026-12-13T11:00:00Z", tokens: 0, cost: 0 },
    ]);
    expect(r.byIp[0].keys).toEqual(["sk-abc***wxyz"]);
    expect(r.byIp[0].tokens).toBe(100);
    expect(r.byKey[0].ips).toEqual(["203.0.113.7"]);
    expect(r.byKey[0].rate429).toBe(1);
    expect(r.byKey[0].cost).toBeCloseTo(0.01);
  });

  it("byKey ipBreakdown carries per-IP counts for Admin key detail", () => {
    const r = aggregateSpamRanking([
      { clientIp: "203.0.113.7", country: "ID", apiKeyMasked: "sk-abc***wxyz", status: "ok", timestamp: "2026-12-13T10:00:00Z", tokens: 100, cost: 0.01 },
      { clientIp: "203.0.113.7", country: "ID", apiKeyMasked: "sk-abc***wxyz", status: "429", timestamp: "2026-12-13T11:00:00Z", tokens: 0, cost: 0 },
      { clientIp: "198.51.100.9", country: "US", apiKeyMasked: "sk-abc***wxyz", status: "error", timestamp: "2026-12-13T12:00:00Z", tokens: 50, cost: 0.02 },
      { clientIp: "198.51.100.9", country: "US", apiKeyMasked: "sk-other***1234", status: "ok", timestamp: "2026-12-13T12:30:00Z", tokens: 10, cost: 0 },
    ]);
    const key = r.byKey.find((k) => k.apiKeyMasked === "sk-abc***wxyz");
    expect(key.uniqueIps).toBe(2);
    expect(key.ipBreakdown).toHaveLength(2);
    expect(key.ipBreakdown[0]).toMatchObject({ ip: "203.0.113.7", country: "ID", requests: 2, errors: 1, rate429: 1, lastSeen: "2026-12-13T11:00:00Z" });
    expect(key.ipBreakdown[1]).toMatchObject({ ip: "198.51.100.9", requests: 1, errors: 1, rate429: 0 });
    const ip = r.byIp.find((i) => i.ip === "198.51.100.9");
    expect(ip.uniqueKeys).toBe(2);
    expect(ip.keyBreakdown.map((k) => k.apiKeyMasked).sort()).toEqual(["sk-abc***wxyz", "sk-other***1234"]);
  });

  it("ipBreakdown is bounded to top 10 IPs per key", () => {
    const rows = Array.from({ length: 15 }, (_, i) => ({
      clientIp: `203.0.113.${i + 1}`, country: "ID", apiKeyMasked: "sk-abc***wxyz",
      status: "ok", timestamp: "2026-12-13T10:00:00Z", tokens: 1, cost: 0,
    }));
    const r = aggregateSpamRanking(rows);
    expect(r.byKey[0].uniqueIps).toBe(15);
    expect(r.byKey[0].ipBreakdown).toHaveLength(10);
  });
});
