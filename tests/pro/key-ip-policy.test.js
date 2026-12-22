// 9Router Pro — per-key IP policy: clean + verdict (exact, CIDR, allowlist).
import assert from "node:assert";
import { cleanKeyIpPolicy, keyIpVerdict, normalizeIpEntry } from "@/lib/db/repos/keyIpPolicyRepo.js";

describe("cleanKeyIpPolicy", () => {
  it("empty/junk → null, dedupes and normalizes", () => {
    assert.equal(cleanKeyIpPolicy(null), null);
    assert.equal(cleanKeyIpPolicy({ blocked: [], allowed: [] }), null);
    assert.deepEqual(
      cleanKeyIpPolicy({ blocked: ["203.0.113.7", "203.0.113.7", "junk"], allowed: ["198.51.100.0/24"] }),
      { blocked: ["203.0.113.7"], allowed: ["198.51.100.0/24"] },
    );
  });
  it("rejects bad entries", () => {
    assert.equal(normalizeIpEntry("999.1.1.1"), null);
    assert.equal(normalizeIpEntry("203.0.113.0/33"), null);
    assert.equal(normalizeIpEntry("example.com"), null);
    assert.equal(normalizeIpEntry("2001:db8::1"), "2001:db8::1");
    // Canonical form: leading zeros / v4-mapped v6 must match socket IPs.
    assert.equal(normalizeIpEntry("010.0.0.1"), "10.0.0.1");
    assert.equal(normalizeIpEntry("::ffff:203.0.113.7"), "203.0.113.7");
    assert.equal(normalizeIpEntry("::ffff:203.0.113.0/24"), "203.0.113.0/24");
  });
});

describe("keyIpVerdict", () => {
  it("blocked exact + CIDR, blocked wins over allowed", () => {
    const p = { blocked: ["203.0.113.7", "198.51.100.0/24"], allowed: ["203.0.113.7"] };
    assert.equal(keyIpVerdict(p, "203.0.113.7"), "blocked");
    assert.equal(keyIpVerdict(p, "198.51.100.55"), "blocked");
    assert.equal(keyIpVerdict(p, "192.0.2.1"), "not-allowed");
  });
  it("allowlist only: listed passes, others rejected, unknown rejected", () => {
    const p = { blocked: [], allowed: ["203.0.113.0/24"] };
    assert.equal(keyIpVerdict(p, "203.0.113.9"), null);
    assert.equal(keyIpVerdict(p, "203.0.114.9"), "not-allowed");
    assert.equal(keyIpVerdict(p, "unknown"), "not-allowed");
  });
  it("no policy → pass; v4-mapped v6 matches", () => {
    assert.equal(keyIpVerdict(null, "203.0.113.7"), null);
    assert.equal(keyIpVerdict({ blocked: ["203.0.113.7"], allowed: [] }, "::ffff:203.0.113.7"), "blocked");
  });
});
