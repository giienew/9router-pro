export default {
  id: "bansos-gratis",
  priority: 125,
  alias: "bs3",
  aliases: ["bansos3"],
  uiAlias: "bs3",
  display: {
    name: "Bansos Gratis",
    icon: "hub",
    color: "#059669",
    textIcon: "BG",
    website: "https://bansos.gratis",
    notice: {
      apiKeyUrl: "https://bansos.gratis",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://bansos.gratis/v1/chat/completions",
    validateUrl: "https://bansos.gratis/v1/models",
    usage: { urls: ["https://bansos.gratis/v1/dashboard/billing/subscription", "https://bansos.gratis/v1/dashboard/billing/usage"] },
  },
  models: [
    { id: "claude-fable-5.2", name: "Claude Fable 5.2" },
    { id: "deepseek-v4.1-flash-1017", name: "Deepseek V4.1 Flash 1017" },
    { id: "glm-5.4", name: "Glm 5.4" },
  ],
  modelsFetcher: { url: "https://bansos.gratis/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
