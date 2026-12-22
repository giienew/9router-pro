export default {
  id: "gonka",
  priority: 125,
  alias: "gonka",
  aliases: ["easy-gonkaai"],
  uiAlias: "gonka",
  display: {
    name: "Easy GonkaAI",
    icon: "hub",
    color: "#65A30D",
    textIcon: "GK",
    website: "https://gonka-api.org",
    notice: {
      apiKeyUrl: "https://gonka-api.org/dashboard",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.gonka-api.org/v1/chat/completions",
    validateUrl: "https://api.gonka-api.org/v1/models",
    usage: { urls: ["https://api.gonka-api.org/v1/usage", "https://api.gonka-api.org/v1/balance", "https://hskyauefqcgbvgvxkluj.supabase.co/functions/v1/agent-account"] },
  },
  models: [
    { id: "MiniMaxAI/MiniMax-M2.7", name: "Minimax M2.7" },
    { id: "deepseek-ai/DeepSeek-V4-Flash-0731", name: "Deepseek V4 Flash 0731" },
    { id: "zai-org/GLM-5.3-Flash", name: "Glm 5.3 Flash" },
  ],
  modelsFetcher: { url: "https://api.gonka-api.org/v1/models", type: "openai" },
  passthroughModels: true,
  features: { usage: true, usageApikey: true },
};
