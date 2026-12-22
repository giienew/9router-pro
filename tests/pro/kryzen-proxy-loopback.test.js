// 9Router Pro: kryzen-proxy per-IP limits — direct loopback callers
// (the same-box router) aggregate all local users behind 127.0.0.1, so
// they skip per-IP caps; forwarded/spoofed requests keep their bucket.
// Run: npx vitest run pro/kryzen-proxy-loopback.test.js (from tests/)
import { describe, it, expect, beforeAll } from "vitest";
import os from "node:os";
import path from "node:path";

let acquireLimits, checkLimits, clientIp, createStreamRedactor,
  isDirectLoopback, parseLimit, readBody, redactSecrets, stripSecrets;

beforeAll(async () => {
  process.env.KRYZEN_UPSTREAM_BASE_URL = "http://127.0.0.1:9/v1";
  process.env.KRYZEN_UPSTREAM_API_KEY = "test-dummy";
  process.env.KRYZEN_PROXY_RPM = "1";
  process.env.KRYZEN_PROXY_MAX_INFLIGHT = "2";
  process.env.KRYZEN_PROXY_STATE = path.join(
    os.tmpdir(), `kryzen-proxy-test-${process.pid}.json`);
  ({ acquireLimits, checkLimits, clientIp, createStreamRedactor,
     isDirectLoopback, parseLimit, readBody, redactSecrets, stripSecrets } =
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

  it("keys forwarded buckets by the CF address", () => {
    expect(clientIp(req({ "cf-connecting-ip": "198.51.100.9" }, "127.0.0.1")))
      .toBe("198.51.100.9");
  });

  it("does not trust X-Forwarded-For without a trusted proxy", () => {
    // Client-controlled XFF must not let a caller rotate fake IPs
    // around the per-IP caps; the socket address keys the bucket.
    expect(clientIp(req({ "x-forwarded-for": "198.51.100.10, 10.0.0.1" }, "127.0.0.1")))
      .toBe("127.0.0.1");
    expect(clientIp(
      req({ "x-forwarded-for": "198.51.100.10, 10.0.0.1" }, "127.0.0.1"),
      { trustXff: true },
    )).toBe("198.51.100.10");
  });

  it("falls back to the socket address for garbage forwarded values", () => {
    expect(clientIp(req({ "cf-connecting-ip": "not-an-ip" }, "127.0.0.1")))
      .toBe("127.0.0.1");
    expect(clientIp(
      req({ "x-forwarded-for": "garbage, 10.0.0.1" }, "127.0.0.1"),
      { trustXff: true },
    )).toBe("127.0.0.1");
  });
});

describe("parseLimit (env caps fail closed)", () => {
  it("falls back to the default for NaN / invalid values", () => {
    expect(parseLimit("abc", 30)).toBe(30);
    expect(parseLimit("NaN", 30)).toBe(30);
    expect(parseLimit("0", 30)).toBe(30);
    expect(parseLimit("-5", 30)).toBe(30);
    expect(parseLimit("Infinity", 30)).toBe(30);
    expect(parseLimit("", 30)).toBe(30);
    expect(parseLimit(undefined, 30)).toBe(30);
  });

  it("keeps valid values and enforces the range", () => {
    expect(parseLimit("45", 30)).toBe(45);
    expect(parseLimit("45.9", 30)).toBe(45);
    expect(parseLimit("70000", 20129, { min: 1, max: 65535 })).toBe(20129);
  });
});

describe("supply-key redaction", () => {
  // Test env key is "test-dummy" (see beforeAll).
  it("scrubs the literal key from relayed text, JSON or not", () => {
    expect(redactSecrets("invalid api key: test-dummy, retry"))
      .toBe("invalid api key: [redacted], retry");
    expect(redactSecrets("<html>key test-dummy</html>"))
      .toBe("<html>key [redacted]</html>");
  });

  it("drops credential fields and scrubs string values", () => {
    expect(stripSecrets({
      error: { message: "bad key test-dummy", api_key: "test-dummy" },
      totals: { total_tokens: 12 },
    })).toEqual({
      error: { message: "bad key [redacted]" },
      totals: { total_tokens: 12 },
    });
  });

  it("scrubs a key split across stream chunks", () => {
    const redactor = createStreamRedactor();
    const out = Buffer.concat([
      redactor.push(Buffer.from("data: test-du")),
      redactor.push(Buffer.from("mmy done\n\n")),
      redactor.flush(),
    ]).toString("utf8");
    expect(out).toBe("data: [redacted] done\n\n");
  });

  it("passes ordinary stream bytes through unheld", () => {
    const redactor = createStreamRedactor();
    expect(redactor.push(Buffer.from("data: hello\n\n")).toString())
      .toBe("data: hello\n\n");
    expect(redactor.flush().length).toBe(0);
  });
});

describe("acquireLimits (concurrent cap overshoot)", () => {
  it("bounds global concurrency and frees slots on release", () => {
    const a = acquireLimits("127.0.0.1", { loopbackDirect: true });
    const b = acquireLimits("127.0.0.1", { loopbackDirect: true });
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    expect(acquireLimits("127.0.0.1", { loopbackDirect: true }).error)
      .toBe("concurrency");
    a.release(0);
    const c = acquireLimits("127.0.0.1", { loopbackDirect: true });
    expect(c.error).toBeNull();
    b.release(0);
    c.release(0);
  });

  it("counts reservations against the per-IP token cap", () => {
    // A reservation larger than the whole daily cap is rejected at
    // admission instead of overshooting once usage settles, and the
    // rejection does not consume the minute bucket.
    expect(acquireLimits("203.0.113.99", { reserveTokens: 20_000_000 }).error)
      .toBe("ip-day-tokens");
    const ok = acquireLimits("203.0.113.99", { reserveTokens: 1000 });
    expect(ok.error).toBeNull();
    ok.release(0);
  });

  it("release is idempotent", () => {
    const a = acquireLimits("127.0.0.1", { loopbackDirect: true });
    a.release(0);
    a.release(0);
    const b = acquireLimits("127.0.0.1", { loopbackDirect: true });
    const c = acquireLimits("127.0.0.1", { loopbackDirect: true });
    expect(b.error).toBeNull();
    expect(c.error).toBeNull();
    b.release(0);
    c.release(0);
  });
});

describe("readBody", () => {
  it("rejects immediately when the response is already destroyed", async () => {
    const { EventEmitter } = await import("node:events");
    const fakeReq = new EventEmitter();
    await expect(readBody(fakeReq, { destroyed: true }))
      .rejects.toThrow("client-disconnected");
  });
});
