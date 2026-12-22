export default {
  id: "cantrustai",
  priority: 125,
  alias: "bn",
  aliases: ["cantrust"],
  uiAlias: "bn",
  display: {
    name: "CanTrustAI",
    icon: "hub",
    color: "#0891B2",
    textIcon: "CT",
    website: "https://cantrustai.xyz",
    notice: {
      apiKeyUrl: "https://cantrustai.xyz",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.cantrustai.xyz/v1/chat/completions",
    validateUrl: "https://api.cantrustai.xyz/v1/models",
    usage: { urls: ["https://api.cantrustai.xyz/v1/balance"] },
  },
  models: [
    { id: "deepseek/deepseek-v4.1-flash", name: "Deepseek V4.1 Flash" },
  ],
  modelsFetcher: { url: "https://api.cantrustai.xyz/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
