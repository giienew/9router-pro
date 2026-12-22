// Community providers ("Bantuan Komunitas") — SERVER ONLY.
//
// Shared free lanes donated by the community. No supply credential
// ships in this code: the Kryzen Team Free lane talks to the
// community supply proxy (tools/kryzen-proxy), which holds the
// donated upstream base URL + API key in its own server environment
// and bounds abuse with per-IP limits and daily caps. Anyone who
// copies this code only gets the proxy's public address — there is
// no key here to steal, and rotating the supply key happens on the
// proxy server without a router release.
//
// The base URL stays out of the registry entry (imported by client
// code) so it never shows in the dashboard UI or client bundle.
// Only server code imports this module:
// open-sse/providers/index.js (transport injection),
// src/sse/services/auth.js (virtual no-auth connection) and
// src/app/api/v1/models/route.js (live model feed).
//
// Self-hosters can point the lane at their own supply instead:
// KRYZEN_TEAM_BASE_URL / KRYZEN_TEAM_API_KEY in the environment win
// over the community proxy defaults. The default apiKey is a
// placeholder the proxy ignores (it injects the real supply key).
export const COMMUNITY_PROVIDERS = {
  "kryzen-team": {
    baseUrl: process.env.KRYZEN_TEAM_BASE_URL || "https://kryzen.exsala.de/v1",
    apiKey: process.env.KRYZEN_TEAM_API_KEY || "kryzen-community",
  },
};

export function getCommunityProvider(providerId) {
  return COMMUNITY_PROVIDERS[providerId] || null;
}
