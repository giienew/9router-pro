// Kryzen Team Free — community provider ("Bantuan Komunitas").
// Shared free lane from Kryzen Team: no user credential, and the base
// URL / API key are intentionally NOT shown in the UI. They live in
// open-sse/providers/community.js (server-only, never imported by
// client code) and are injected into the transport by
// open-sse/providers/index.js + the virtual no-auth connection in
// src/sse/services/auth.js. Models auto-detect from the upstream
// /models feed (passthroughModels + live feed in /v1/models); the one
// seeds below keep the lane listed while the upstream is unreachable.
export default {
  id: "kryzen-team",
  alias: "kryzen",
  aliases: ["kryzen-team-free"],
  uiAlias: "kryzen",
  display: {
    name: "Kryzen Team Free",
    icon: "volunteer_activism",
    color: "#DC2626",
    textIcon: "KT",
  },
  category: "free",
  community: true,
  priority: 45,
  hasFree: true,
  noAuth: true,
  passthroughModels: true,
  transport: {
    format: "openai",
    headers: {
      // The upstream sits behind Cloudflare, which 403s (error 1010)
      // non-browser user agents.
      "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    },
  },
  models: [
    { id: "subq-savant-1.4-uncensored", name: "SubQ Savant 1.4 Uncensored" },
    { id: "subq-savant-1.5-uncensored", name: "subq-savant-1.5-uncensored" },
    { id: "sb/subq-savant-1.4", name: "sb/subq-savant-1.4" },
    { id: "sb/subq-savant-1.5", name: "sb/subq-savant-1.5" },
  ],
};
