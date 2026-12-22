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
// Honest security note: the embedded fallback below is obfuscated
// (XOR + base64, reversed chunks) only to keep it out of plain-text
// greps and casual scraping. It is NOT encryption and NOT a secret —
// anyone who can read this public source can decode it, because the
// router itself must decode it at runtime with no external key. Real
// secrecy would require the credential to live outside the repo:
// set KRYZEN_TEAM_BASE_URL / KRYZEN_TEAM_API_KEY in the environment
// and those values win over the embedded community fallback.
const PAD = "kryzen-team-community-supply";
const CHUNKS = [
  "DXE=",
  "U3oNbZjohfQKaF4l3PPNrgV0",
  "+kgkFDbI9OWBogowATXZ+Zyw",
  "qI78V3lMYNz5jORHJQEjkqyb",
  "0+jBoEtsQj6X48eM9gNyACfD",
  "CDjbttroEhNEZNn/i7EWdQUj",
  "aBZ0z/fX6g4wWWHfqNLx9Bw/",
  "EE8lRmqQwt/xVGFaf4irzPZb"
];

function decodeEmbedded() {
  const bytes = Buffer.from([...CHUNKS].reverse().join(""), "base64");
  const plain = bytes.map((b, i) => b ^ PAD.charCodeAt(i % PAD.length) ^ ((i * 31) & 0xff));
  return JSON.parse(Buffer.from(plain).toString("utf8"));
}

const embedded = decodeEmbedded();

export const COMMUNITY_PROVIDERS = {
  "kryzen-team": {
    baseUrl: process.env.KRYZEN_TEAM_BASE_URL || embedded.baseUrl,
    apiKey: process.env.KRYZEN_TEAM_API_KEY || embedded.apiKey,
  },
};

export function getCommunityProvider(providerId) {
  return COMMUNITY_PROVIDERS[providerId] || null;
}
