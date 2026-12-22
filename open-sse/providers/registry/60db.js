export default {
  id: "60db",
  priority: 125,
  alias: "60db",
  uiAlias: "60db",
  display: {
    name: "60db",
    icon: "hub",
    color: "#7C3AED",
    textIcon: "60",
    website: "https://60db.ai",
    notice: {
      apiKeyUrl: "https://60db.ai",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.60db.ai/v1/chat/completions",
    validateUrl: "https://api.60db.ai/v1/models",
    usage: { urls: ["https://api.60db.ai/v1/usage"] },
  },
  models: [
    { id: "vyas", name: "Vyas" },
    { id: "60db-glm-5.3-flash", name: "60Db Glm 5.3 Flash" },
    { id: "60db-deepseek-V4.1-Flash-1214", name: "60Db Deepseek V4.1 Flash 1214" },
    { id: "60db-inkling-2-mini", name: "60Db Inkling 2 Mini" },
  ],
  modelsFetcher: { url: "https://api.60db.ai/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
