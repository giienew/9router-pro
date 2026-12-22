export default {
  id: "ascnd",
  priority: 125,
  alias: "bs",
  aliases: ["bansos", "bansos4"],
  uiAlias: "bs",
  display: {
    name: "Ascnd",
    icon: "hub",
    color: "#2563EB",
    textIcon: "AS",
    website: "https://api.ascnd.my.id",
    notice: {
      apiKeyUrl: "https://api.ascnd.my.id",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.ascnd.my.id/v1/chat/completions",
    validateUrl: "https://api.ascnd.my.id/v1/models",
    usage: { urls: ["https://api.ascnd.my.id/api/usage/token/"] },
  },
  models: [
    { id: "deepseek-v4-flash-0731", name: "Deepseek V4 Flash 0731" },
    { id: "deepseek-v4.1-flash-1017", name: "Deepseek V4.1 Flash 1017" },
    { id: "deepseek-v4.1-flash-1017-fast", name: "Deepseek V4.1 Flash 1017 Fast" },
  ],
  modelsFetcher: { url: "https://api.ascnd.my.id/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
