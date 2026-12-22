export default {
  id: "smartsproxy",
  priority: 125,
  alias: "smartsproxy",
  aliases: ["smart-proxy"],
  uiAlias: "smartsproxy",
  display: {
    name: "Smart Proxy",
    icon: "hub",
    color: "#334155",
    textIcon: "SP",
    website: "https://smartsproxy.cloud",
    notice: {
      apiKeyUrl: "https://smartsproxy.cloud",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.smartsproxy.cloud/v1/chat/completions",
    validateUrl: "https://api.smartsproxy.cloud/v1/models",
  },
  models: [
    { id: "deepseek-v4-flash-0731", name: "Deepseek V4 Flash 0731" },
  ],
  modelsFetcher: { url: "https://api.smartsproxy.cloud/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
