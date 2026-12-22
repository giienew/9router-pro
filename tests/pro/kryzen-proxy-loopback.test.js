// 9Router Pro: kryzen-proxy per-IP limits — direct loopback callers
// (the same-box router) aggregate all local users behind 127.0.0.1, so
// they skip per-IP caps; forwarded/spoofed requests keep their bucket.
// Run: npx vitest run pro/kryzen-proxy-loopback.test.js (from tests/)
import { describe, it, expect, beforeAll } from "vitest";
import os from "node:os";
import path from "node:path";

let checkLimits, clientIp, isDirectLoopback;

beforeAll(async () => {
  process.env.KRYZEN_UPSTREAM_BASE_URL = "http://127.0.0.1:9/v1";
  process.env.KRYZEN_UPSTREAM_API_KEY = "test-dummy";
  process.env.KRYZEN_PROXY_RPM = "1";
  process.env.KRYZEN_PROXY_STATE = path.join(
    os.tmpdir(), `kryzen-proxy-test-${process.pid}.json`);
  ({ checkLimits, clientIp, isDirectLoopback } =
    await import("../../tools/kryzen-proxy/server.mjs"));
});

const req = (headers, remoteAddress) => ({ headers, socket: { remoteAddress } });

describe("isDirectLoopback", () => {
  it("accepts same-box callers with no proxy headers", () => {
    expect(isDirectLoopback(req({}, "127.0.0.1"))).toBe(true);
    expect(isDirectLoopback(req({}, "::1"))).toBe(true);
    expect(isDirectLoopback(req({}, "::ffff:127.0.0.1"))).toBe(true);
  });

  it("rejects forwarded requests, including XFF loopback spoofs", () => {
    expect(isDirectLoopback(req({ "x-forwarded-for": "127.0.0.1" }, "127.0.0.1"))).toBe(false);
    expect(isDirectLoopback(req({ "cf-connecting-ip": "203.0.113.7" }, "127.0.0.1"))).toBe(false);
    expect(isDirectLoopback(req({}, "203.0.113.7"))).toBe(false);
  });
});

describe("checkLimits", () => {
  it("never per-IP limits direct loopback callers", () => {
    for (let i = 0; i < 5; i++) {
      expect(checkLimits("127.0.0.1", { loopbackDirect: true })).toBeNull();
    }
  });

  it("still rate-limits forwarded callers at RPM", () => {
    expect(checkLimits("203.0.113.7")).toBeNull();
    expect(checkLimits("203.0.113.7")).toBe("rate");
  });

  it("keys forwarded buckets by the forwarded address", () => {
    expect(clientIp(req({ "cf-connecting-ip": "198.51.100.9" }, "127.0.0.1")))
      .toBe("198.51.100.9");
    expect(clientIp(req({ "x-forwarded-for": "198.51.100.10, 10.0.0.1" }, "127.0.0.1")))
      .toBe("198.51.100.10");
  });
});
