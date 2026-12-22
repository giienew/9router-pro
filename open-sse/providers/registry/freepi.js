export default {
  id: "freepi",
  priority: 125,
  alias: "freepi",
  uiAlias: "freepi",
  display: {
    name: "Freepi",
    icon: "hub",
    color: "#16A34A",
    textIcon: "FP",
    website: "https://freepi.ai",
    notice: {
      apiKeyUrl: "https://freepi.ai/dashboard/api",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://inference.freepi.ai/v1/chat/completions",
    validateUrl: "https://inference.freepi.ai/v1/models",
  },
  models: [
    { id: "deepseek-v4.1-flash", name: "Deepseek V4.1 Flash" },
  ],
  modelsFetcher: { url: "https://inference.freepi.ai/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
