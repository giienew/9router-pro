// 9Router Pro: duplicate base-URL guard — adding a provider whose base
// URL already exists (custom node or built-in) must be refused.
// Run: npx vitest run pro/provider-base-url-dedupe.test.js (from tests/)
import { describe, it, expect } from "vitest";
import {
  normalizeBaseUrlForCompare,
  findDuplicateBaseUrl,
  duplicateBaseUrlMessage,
} from "../../src/lib/providerBaseUrlDedupe.js";

describe("normalizeBaseUrlForCompare", () => {
  it("collapses scheme/www/port/trailing-slash/endpoint spellings", () => {
    const a = normalizeBaseUrlForCompare("https://api.example.com/v1/");
    expect(normalizeBaseUrlForCompare("http://www.api.example.com/v1")).toBe(a);
    expect(normalizeBaseUrlForCompare("https://API.example.com:443/v1/chat/completions")).toBe(a);
    expect(normalizeBaseUrlForCompare("api.example.com/v1/messages?x=1")).toBe(a);
    expect(normalizeBaseUrlForCompare("https://api.example.com/v1/embeddings")).toBe(a);
  });

  it("keeps version, tenant path and non-default port significant", () => {
    expect(normalizeBaseUrlForCompare("https://api.example.com/v2"))
      .not.toBe(normalizeBaseUrlForCompare("https://api.example.com/v1"));
    expect(normalizeBaseUrlForCompare("https://api.example.com:8443/v1"))
      .not.toBe(normalizeBaseUrlForCompare("https://api.example.com/v1"));
    expect(normalizeBaseUrlForCompare("https://api.example.com/tenant-a/v1"))
      .not.toBe(normalizeBaseUrlForCompare("https://api.example.com/tenant-b/v1"));
  });

  it("treats localhost and 127.0.0.1 as the same host", () => {
    expect(normalizeBaseUrlForCompare("http://localhost:11434/v1"))
      .toBe(normalizeBaseUrlForCompare("http://127.0.0.1:11434/v1/"));
  });

  it("returns null for empty/invalid input", () => {
    expect(normalizeBaseUrlForCompare("")).toBeNull();
    expect(normalizeBaseUrlForCompare(null)).toBeNull();
    expect(normalizeBaseUrlForCompare("ht tp://bad url")).toBeNull();
  });
});

describe("findDuplicateBaseUrl", () => {
  const nodes = [
    { id: "openai-compatible-chat-aaa", name: "Freepi", baseUrl: "https://api.freepi.example/v1" },
    { id: "anthropic-compatible-bbb", name: "Gateway X", baseUrl: "https://gw.example.com/v1" },
  ];

  it("finds an existing custom node regardless of spelling", () => {
    const dup = findDuplicateBaseUrl("http://www.api.freepi.example/v1/chat/completions", { nodes });
    expect(dup?.name).toBe("Freepi");
    expect(dup?.source).toBe("custom");
    expect(duplicateBaseUrlMessage(dup)).toContain("Freepi");
  });

  it("finds built-in providers (all providers, not just custom)", () => {
    const dup = findDuplicateBaseUrl("https://api.anthropic.com/v1", { nodes });
    expect(dup?.source).toBe("builtin");
    expect(dup?.name).toMatch(/anthropic/i);
  });

  it("excludes the node being edited", () => {
    expect(findDuplicateBaseUrl("https://gw.example.com/v1/", { nodes, excludeNodeId: "anthropic-compatible-bbb" }))
      .toBeNull();
  });

  it("trailing-dot host does not bypass the guard", () => {
    expect(normalizeBaseUrlForCompare("https://api.example.com./v1"))
      .toBe(normalizeBaseUrlForCompare("https://api.example.com/v1"));
  });

  it("shared endpoint resolves to the apikey card, not the noAuth one", () => {
    // mimo-free (noAuth) and mmf (apikey) share one base URL; adding it
    // must land on mmf, where a key can actually be attached.
    const dup = findDuplicateBaseUrl("https://api.xiaomimimo.com/api/free-ai/openai/chat", { nodes: [] });
    expect(dup?.providerId).toBe("mmf");
  });

  it("returns null for a genuinely new base URL", () => {
    expect(findDuplicateBaseUrl("https://brand-new-gateway.example.org/v1", { nodes })).toBeNull();
  });
});
