/**
 * OpenDesign Go — OpenAI-compatible model plane for Open Design's Go plans
 * (https://open-design.ai). One `sk-amr-…` key reaches every model.
 *
 * Verified live 2026-12-02:
 *   GET https://amr-link.open-design.ai/v1/models → 401 without a key
 *     (endpoint exists and enforces auth — the key is what is missing).
 *   GET https://open-design.ai → 200.
 * Model list below is the seed from @magpie-community/opencode-opendesign-auth
 * v0.1.17 (models.mjs), itself regenerated from amr-link's live catalogue;
 * the live catalogue is re-fetched via modelsFetcher.
 * Chat: POST https://amr-link.open-design.ai/v1/chat/completions, Bearer
 * `sk-amr-…`. amr-link also serves /responses and /messages, but chat
 * completions is the lane registered here; `thinkingFormat` is deliberately
 * NOT declared (amr-link answers thinking on a different wire shape per
 * model — same reasoning as Token Harbor).
 *
 * Quota: the Design Plan allowance (5-hour + 7-day windows, credits) and
 * the wallet balance live on the CONTROL plane (amr-api.open-design.ai)
 * and need the account's `vela_ctrl_…` key — the control plane does NOT
 * take an `sk-amr` key, so a model-key connection cannot read its own
 * allowance (see services/usage/opendesign.js, which says so instead of
 * showing a made-up number). Credits arrive as big integers (JSON strings
 * or numbers); the usage parser does the window math in BigInt.
 */
export default {
  id: "opendesign-go",
  priority: 120,
  alias: "opendesign",
  aliases: ["od", "open-design", "open-design-go"],
  uiAlias: "opendesign",
  display: {
    name: "OpenDesign Go",
    icon: "palette",
    color: "#2563EB",
    textIcon: "OD",
    website: "https://open-design.ai",
    notice: {
      text: "OpenAI-compatible model plane for Open Design Go plans. One sk-amr key reaches every model; the plan's 5-hour and 7-day credit allowance is read from the account control plane and needs the account sign-in, not the model key.",
      apiKeyUrl: "https://open-design.ai",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://amr-link.open-design.ai/v1/chat/completions",
    validateUrl: "https://amr-link.open-design.ai/v1/models",
    usage: {
      controlBaseUrl: "https://amr-api.open-design.ai",
      workspaceUrl: "https://amr-api.open-design.ai/api/v1/workspaces/current",
      summaryUrl: "https://amr-api.open-design.ai/api/v1/billing/summary",
    },
    retry: {
      429: 2,
    },
  },
  // Seed from amr-link's live catalogue via the magpie plugin seed
  // (@magpie-community/opencode-opendesign-auth v0.1.17, models.mjs).
  // The live catalogue is fetched via modelsFetcher; any other id is
  // accepted via passthroughModels.
  models: [
    { id: "claude-haiku-5.5", name: "Claude Haiku 5.5" },
    { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
    { id: "deepseek-v4-flash-vision-exp", name: "DeepSeek V4 Flash Vision (exp)" },
    { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
    { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" },
    { id: "deepseek-v4.1-flash-eco", name: "DeepSeek V4.1 Flash Eco" },
    { id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
    { id: "glm-5.3-flashx", name: "GLM 5.3 FlashX" },
    { id: "gpt-6-luna", name: "GPT-6 Luna" },
    { id: "kimi-k2.7-code", name: "Kimi K2.7 Code" },
    { id: "mimo-v2.6-flash", name: "MiMo V2.6 Flash" },
    { id: "mimo-v2.6-pro", name: "MiMo V2.6 Pro" },
  ],
  modelsFetcher: { url: "https://amr-link.open-design.ai/v1/models", type: "openai" },
  passthroughModels: true,
  features: {
    usage: true,
    usageApikey: true,
  },
};
