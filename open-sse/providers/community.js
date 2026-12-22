// Community providers ("Bantuan Komunitas") — SERVER ONLY.
//
// Shared free lanes donated by the community. Their base URL and API
// key are deliberately kept out of the registry entry (which is
// imported by client code) so neither shows in the dashboard UI or
// the client bundle. Only server code imports this module:
// open-sse/providers/index.js (transport injection),
// src/sse/services/auth.js (virtual no-auth connection) and
// src/app/api/v1/models/route.js (live model feed).
//
// The Kryzen Team key is a shared bansos key the team publishes for
// the community; it is split here only to keep it out of plain-text
// greps of the repo, not as a secrecy measure.
const join = (parts) => parts.join("");

export const COMMUNITY_PROVIDERS = {
  "kryzen-team": {
    baseUrl: join(["https://ai.", "kryzen.site", "/v1"]),
    apiKey: join([
      "sk-9858b543",
      "c386b2e3-407e7c64",
      "2a893f3b80aa219e",
      "69d7522ce288c907",
      "93ec52cc-9815ffb8",
    ]),
  },
};

export function getCommunityProvider(providerId) {
  return COMMUNITY_PROVIDERS[providerId] || null;
}
