// Normalize a community provider's upstream /usage payload.
// Kryzen upstream returns { key, totals: { count, promptTokens,
// completionTokens, cost }, rows, limit, offset } — `limit` there is
// the page size, NOT a token quota, so it is never read as one.
// Remaining tokens only come from an explicit quota/remaining field;
// without one the lane is reported unlimited (no cap detected).
const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);

export function parseCommunityUsage(data) {
  if (!data || typeof data !== "object") return null;
  const totals = data.totals || data.usage || data;
  const promptTokens = num(totals.promptTokens ?? totals.prompt_tokens ?? totals.inputTokens) ?? 0;
  const completionTokens = num(totals.completionTokens ?? totals.completion_tokens ?? totals.outputTokens) ?? 0;
  const usedTokens = num(totals.totalTokens ?? totals.total_tokens) ?? promptTokens + completionTokens;
  const requests = num(totals.count ?? totals.requests ?? totals.requestCount) ?? 0;
  const quotaTokens = num(data.tokenQuota ?? data.quotaTokens ?? data.maxTokens ?? totals.tokenQuota ?? totals.quotaTokens);
  const explicitRemaining = num(data.remainingTokens ?? data.remaining_tokens ?? totals.remainingTokens);
  const remainingTokens = explicitRemaining ?? (quotaTokens !== null ? Math.max(0, quotaTokens - usedTokens) : null);
  return {
    requests,
    promptTokens,
    completionTokens,
    usedTokens,
    quotaTokens,
    remainingTokens,
    unlimited: remainingTokens === null,
  };
}
