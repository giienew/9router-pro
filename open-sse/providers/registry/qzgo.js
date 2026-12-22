export default {
  id: "qzgo",
  priority: 125,
  alias: "bansos2",
  aliases: ["qzrouter"],
  uiAlias: "bansos2",
  display: {
    name: "QzRouter",
    icon: "hub",
    color: "#1E40AF",
    textIcon: "QZ",
    website: "https://qzgo.digtel.id",
    notice: {
      apiKeyUrl: "https://qzgo.digtel.id/portal",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://qzgo.digtel.id/v1/chat/completions",
    validateUrl: "https://qzgo.digtel.id/v1/models",
    usage: { urls: ["https://qzgo.digtel.id/v1/me"] },
  },
  models: [
    { id: "DeepSeek-V4.1-Flash-1017", name: "Deepseek V4.1 Flash 1017" },
    { id: "DeepSeek-V4.1-Flash", name: "Deepseek V4.1 Flash" },
  ],
  modelsFetcher: { url: "https://qzgo.digtel.id/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
