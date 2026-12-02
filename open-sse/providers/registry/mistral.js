export default {
  id: "mistral",
  priority: 80,
  alias: "mistral",
  display: {
    name: "Mistral",
    icon: "air",
    color: "#FF7000",
    textIcon: "MI",
    website: "https://mistral.ai",
    notice: {
      apiKeyUrl: "https://console.mistral.ai/api-keys",
    },
  },
  category: "oauth",
  // Dual-auth like glm: paste a Mistral API key, or OAuth-login with the
  // Mistral account to auto-mint a Vibe Code key. The Vibe key draws on the
  // account's plan allowance (Vibe budget), not the pay-per-use API wallet.
  // Flow (Mistral console, undocumented — probed live 2026-11-20): POST
  // /api/vibe/sign-in {code_challenge, code_challenge_method: "S256"} mints
  // a process; the user approves at the returned sign_in_url; polling the
  // returned poll_url yields an exchange_token once approved; POST
  // /api/vibe/sign-in/{process_id}/exchange {exchange_token, code_verifier}
  // returns the minted {api_key}. No refresh grant — re-login on expiry,
  // same as the official Vibe CLI.
  authModes: ["oauth", "apikey"],
  hasOAuth: true,
  oauth: {
    signInUrl: "https://console.mistral.ai/api/vibe/sign-in",
    codeChallengeMethod: "S256",
    pollIntervalSeconds: 3,
    attemptTtlMs: 5 * 60 * 1000,
  },
  transport: {
    baseUrl: "https://api.mistral.ai/v1/chat/completions",
    validateUrl: "https://api.mistral.ai/v1/models",
    quirks: {
      dropClientMetadata: true,
    },
    // Billing meters (Bearer key): plan name + the two allowances.
    usage: {
      subscriptionUrl: "https://api.mistral.ai/v1/billing/subscription",
      budgetUrl: "https://api.mistral.ai/v1/billing/budget",
    },
  },
  models: [
    { id: "mistral-large-latest", name: "Mistral Large 3" },
    { id: "codestral-latest", name: "Codestral" },
    { id: "mistral-medium-latest", name: "Mistral Medium 3" },
    { id: "mistral-embed", name: "Mistral Embed", kind: "embedding" },
  ],
  serviceKinds: ["llm","imageToText","embedding"],
  embeddingConfig: { baseUrl: "https://api.mistral.ai/v1/embeddings", authType: "apikey", authHeader: "bearer" },
  features: {
    usage: true,
    usageApikey: true,
  },
};
