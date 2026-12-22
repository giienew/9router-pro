export default {
  id: "100ms",
  priority: 125,
  alias: "100ms",
  aliases: ["100milionseek"],
  uiAlias: "100ms",
  display: {
    name: "100M Seek",
    icon: "hub",
    color: "#10B981",
    textIcon: "100",
    website: "https://100milionseek.top",
    notice: {
      apiKeyUrl: "https://100milionseek.top",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://100milionseek.top/v1/chat/completions",
    validateUrl: "https://100milionseek.top/v1/models",
  },
  models: [
    { id: "deepseek-v4.1-flash-free", name: "Deepseek V4.1 Flash Free" },
    { id: "jev-1.13-free", name: "Jev 1.13 Free" },
  ],
  modelsFetcher: { url: "https://100milionseek.top/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
