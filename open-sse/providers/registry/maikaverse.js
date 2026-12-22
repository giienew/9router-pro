export default {
  id: "maikaverse",
  priority: 125,
  alias: "maikaverse",
  uiAlias: "maikaverse",
  display: {
    name: "Maikaverse",
    icon: "hub",
    color: "#171717",
    textIcon: "MV",
    website: "https://maikaverse.cv",
    notice: {
      apiKeyUrl: "https://maikaverse.cv",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://maikaverse.cv/v1/chat/completions",
    validateUrl: "https://maikaverse.cv/v1/models",
  },
  models: [
    { id: "brna/deepseek-4.1-flash-1m", name: "Deepseek 4.1 Flash 1M" },
    { id: "brna/deepseek-v4.1-flash", name: "Deepseek V4.1 Flash" },
    { id: "brna/gpt-oss-120b", name: "Gpt Oss 120B" },
    { id: "brna/qwen-3.8-27b", name: "Qwen 3.8 27B" },
    { id: "tknr/deepseek/deepseek-v4.1-flash-1214-free", name: "Deepseek V4.1 Flash 1214 Free" },
  ],
  modelsFetcher: { url: "https://maikaverse.cv/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
