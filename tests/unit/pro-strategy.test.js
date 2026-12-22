// Pro strategy: sticky last-200 + instant failover order.
// Run from tests/: bun x vitest run unit/pro-strategy.test.js
import { describe, it, expect, beforeEach } from "vitest";
import { orderModelsPro, recordProSuccess, resetProRotation } from "@/sse/services/proStrategy.js";

const fleet = (provider, n) => Array.from({ length: n }, (_, i) => ({ id: `${provider}-${i}`, provider, isActive: true }));

describe("orderModelsPro", () => {
  beforeEach(() => resetProRotation());
  it("no sticky yet: biggest healthy fleet first, dead last", () => {
    const models = ["dead/a", "small/b", "big/c"];
    const conns = [...fleet("small", 1), ...fleet("big", 5)];
    expect(orderModelsPro(models, conns, { comboName: "c" })).toEqual(["big/c", "small/b", "dead/a"]);
  });
  it("sticky last-200 keeps serving first, request after request", () => {
    const models = ["big/a", "small/b"];
    const conns = [...fleet("big", 9), ...fleet("small", 1)];
    recordProSuccess("c", "small/b");
    for (let i = 0; i < 5; i++) {
      expect(orderModelsPro(models, conns, { comboName: "c" })[0]).toBe("small/b");
    }
  });
  it("after failover finds a new 200, the new member becomes sticky", () => {
    const models = ["a/x", "b/y", "c/z"];
    const conns = [...fleet("a", 3), ...fleet("b", 2), ...fleet("c", 1)];
    recordProSuccess("c", "a/x");
    expect(orderModelsPro(models, conns, { comboName: "c" })).toEqual(["a/x", "b/y", "c/z"]);
    recordProSuccess("c", "b/y"); // a errored, failover landed on b
    expect(orderModelsPro(models, conns, { comboName: "c" })).toEqual(["b/y", "a/x", "c/z"]);
  });
  it("sticky is per-combo and ignored when no longer a member", () => {
    recordProSuccess("c1", "b/y");
    expect(orderModelsPro(["a/x", "b/y"], [], { comboName: "c2" })).toEqual(["a/x", "b/y"]);
    expect(orderModelsPro(["a/x", "c/z"], [], { comboName: "c1" })).toEqual(["a/x", "c/z"]);
  });
  it("variants resolve through backing; short lists untouched", () => {
    const out = orderModelsPro(["my-variant", "live/b"], fleet("live", 2), {
      comboName: "c", resolveBacking: (m) => (m === "my-variant" ? "dead/a" : null),
    });
    expect(out).toEqual(["live/b", "my-variant"]);
    expect(orderModelsPro(["a/x"], fleet("a", 1))).toEqual(["a/x"]);
  });
});
