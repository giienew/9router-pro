import { describe, expect, it } from "vitest";
import { renderPrometheusMetrics, recordChatRequest, recordCacheEvent, escapeLabelValue } from "@/lib/prometheusMetrics.js";
import { buildCacheKey } from "@/lib/responseCache.js";

describe("prometheus metrics", () => {
  it("renders exposition text with bounded labels", () => {
    recordChatRequest(200);
    recordChatRequest(503);
    recordCacheEvent("exact");
    recordCacheEvent("bogus");
    const text = renderPrometheusMetrics({
      version: "0.5.109-pro.41",
      uptimeSeconds: 60,
      rssBytes: 123,
      dbUp: true,
      connectionsTotal: 10,
      connectionsActive: 8,
      usageTodayRequests: 5,
      usageTodayTokens: 99,
      usageTodayCostUsd: 0.5,
    });
    expect(text).toContain('ninerouter_build_info{version="0.5.109-pro.41"} 1');
    expect(text).toContain('ninerouter_connections{state="active"} 8');
    expect(text).toContain('ninerouter_usage_today_tokens 99');
    expect(text).toMatch(/ninerouter_chat_requests_total\{status_class="2xx"\} [1-9]/);
    expect(text).toMatch(/ninerouter_chat_requests_total\{status_class="5xx"\} [1-9]/);
    expect(text).toMatch(/ninerouter_cache_events_total\{result="exact"\} [1-9]/);
    expect(text).not.toContain("bogus");
    expect(text.endsWith("\n")).toBe(true);
  });

  it("escapes label values", () => {
    expect(escapeLabelValue('a"b\\c\nd')).toBe('a\\"b\\\\c\\nd');
  });

  it("scopes the exact cache key per caller", () => {
    const body = { model: "m", messages: [{ role: "user", content: "hi" }] };
    expect(buildCacheKey(body, "scope-a")).toBe(buildCacheKey(body, "scope-a"));
    expect(buildCacheKey(body, "scope-a")).not.toBe(buildCacheKey(body, "scope-b"));
    expect(buildCacheKey(body, "scope-a")).not.toBe(buildCacheKey(body));
  });
});
