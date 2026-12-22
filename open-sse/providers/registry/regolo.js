export default {
  id: "regolo",
  priority: 125,
  alias: "regolo",
  aliases: ["gktw"],
  uiAlias: "regolo",
  display: {
    name: "Regolo",
    icon: "hub",
    color: "#0F766E",
    textIcon: "RG",
    website: "https://regolo.ai",
    notice: {
      apiKeyUrl: "https://regolo.ai",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.regolo.ai/v1/chat/completions",
    validateUrl: "https://api.regolo.ai/v1/models",
  },
  models: [
    { id: "deepseek-v4.1-flash", name: "Deepseek V4.1 Flash" },
  ],
  modelsFetcher: { url: "https://api.regolo.ai/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
