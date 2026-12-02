/**
 * DeepRelay — OpenAI-compatible aggregator (https://deeprelay.ai).
 *
 * Verified live 2026-12-02 (no key needed for the catalogue):
 *   GET https://api.deeprelay.ai/v1/models → 200, 53 models, 20 chat.
 *   GET https://api.deeprelay.ai/v1/openapi.json → 200 (billing schemas).
 * Chat: POST https://api.deeprelay.ai/v1/chat/completions, Bearer key.
 * Billing (needs the `billing:read` scope; a dashboard key carries it):
 *   GET /v1/billing/subscription — monthly + weekly weighted-token pools,
 *     web searches, metered cost vs the plan backstop.
 *   GET /v1/billing/balance — wallet credit (balance_cents/balance_dollars)
 *     plus the live burn rate (burn_cents_per_hour, null = unknown).
 * A key without billing:read can still run inference; only quota display
 * is refused (see services/usage/deeprelay.js).
 *
 * Model ids below are the bare slugs. The live catalogue ids carry the
 * `deeprelay/` prefix (e.g. `deeprelay/kimi-k3`) and list each bare slug
 * in their `aliases` array, so the API resolves the bare form; the
 * `deeprelay/<slug>` form also works via passthroughModels.
 */
export default {
  id: "deeprelay",
  priority: 120,
  alias: "deeprelay",
  aliases: ["dr", "deep-relay"],
  uiAlias: "deeprelay",
  display: {
    name: "DeepRelay",
    icon: "hub",
    color: "#0E7490",
    textIcon: "DR",
    website: "https://deeprelay.ai",
    notice: {
      text: "OpenAI-compatible aggregator. $0.99/mo flat plan covers a named set of models against monthly + weekly weighted-token pools; everything else bills per-token from a prepaid wallet. Model ids are bare (e.g. deepseek-v4.1-flash, glm-5.3) and are fetched live from the provider.",
      apiKeyUrl: "https://deeprelay.ai/docs",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.deeprelay.ai/v1/chat/completions",
    // Public endpoint (200 without a key), so it proves reachability, not
    // key validity — same caveat as Token Harbor. Quota calls do auth.
    validateUrl: "https://api.deeprelay.ai/v1/models",
    usage: {
      subscriptionUrl: "https://api.deeprelay.ai/v1/billing/subscription",
      balanceUrl: "https://api.deeprelay.ai/v1/billing/balance",
    },
    retry: {
      429: 2,
    },
  },
  // Seed from the live /v1/models response (modality=chat), 2026-12-02.
  // The live catalogue is fetched via modelsFetcher; any other id is
  // accepted via passthroughModels.
  models: [
    { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro 0813" },
    { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash 1017" },
    { id: "deepseek-v4.1-flash-1017-fast", name: "DeepSeek V4.1 Flash 1017 Fast" },
    { id: "muse-glimmer-30b", name: "Muse Glimmer 30B" },
    { id: "muse-spark-open-816b-a42b", name: "Muse Spark Open 816B A42B" },
    { id: "minimax-m3.1-flash", name: "Minimax M3.1 Flash" },
    { id: "kimi-k3", name: "Kimi K3" },
    { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro" },
    { id: "gpt-oss-120b", name: "GPT-OSS 120B" },
    { id: "qwen3.5-9b", name: "Qwen3.5 9B" },
    { id: "qwen3.6-plus", name: "Qwen3.6 Plus" },
    { id: "qwen3.7-max", name: "Qwen3.7 Max" },
    { id: "qwen3.7-plus", name: "Qwen3.7 Plus" },
    { id: "qwen3.8-flash", name: "Qwen3.8 Flash" },
    { id: "qwen3.8-max", name: "Qwen3.8 Max" },
    { id: "qwen4-max", name: "Qwen4 Max" },
    { id: "glm-5.2", name: "GLM 5.2" },
    { id: "glm-5.3", name: "GLM 5.3" },
    { id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
    { id: "glm-5.4", name: "GLM 5.4" },
  ],
  modelsFetcher: { url: "https://api.deeprelay.ai/v1/models?modality=chat", type: "openai" },
  passthroughModels: true,
  features: {
    usage: true,
    usageApikey: true,
  },
};
