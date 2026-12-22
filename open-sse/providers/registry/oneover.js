export default {
  id: "oneover",
  priority: 125,
  alias: "oneover",
  uiAlias: "oneover",
  display: {
    name: "OneOver",
    icon: "hub",
    color: "#DB2777",
    textIcon: "OO",
    website: "https://oneover.com",
    notice: {
      apiKeyUrl: "https://oneover.com",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.oneover.com/functions/v1/openai-v1/chat/completions",
    validateUrl: "https://api.oneover.com/functions/v1/openai-v1/models",
  },
  models: [
    { id: "claude-haiku-5-5", name: "Claude Haiku 5 5" },
    { id: "deepseek-v4-flash", name: "Deepseek V4 Flash" },
    { id: "muse-spark-1.3", name: "Muse Spark 1.3" },
    { id: "claude-opus-5-5", name: "Claude Opus 5 5" },
  ],
  modelsFetcher: { url: "https://api.oneover.com/functions/v1/openai-v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
