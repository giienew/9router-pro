// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Server-side store for device-code PKCE verifiers (audit item 6b).
// The verifier must never leave the server in a JSON response: the
// device-code endpoint stores it keyed by device_code (MiniMax polls with
// the user_code instead, so that is the fallback key), and the poll
// endpoint reads it back. Entries expire after 15 minutes — device codes
// themselves live ~10-15 min — and are consumed on a successful poll, so
// a captured device code cannot be replayed for a second exchange.
// Per-attempt poll URLs (Mistral) ride along the same way: the console
// hands out one poll URL per sign-in attempt, and it stays server-side
// next to the verifier instead of round-tripping through the browser.
const DEVICE_CODE_TTL_MS = 15 * 60 * 1000;

const sessions = new Map(); // deviceCode → { codeVerifier, provider, pollUrl, createdAt }

export function storeDeviceCodeSession(deviceCode, { codeVerifier, provider, pollUrl } = {}) {
  if (!deviceCode || !codeVerifier) return false;
  sessions.set(deviceCode, {
    codeVerifier,
    provider: provider || null,
    pollUrl: typeof pollUrl === "string" && pollUrl ? pollUrl : null,
    createdAt: Date.now(),
  });
  return true;
}

export function lookupDeviceCodeSession(deviceCode) {
  if (!deviceCode) return null;
  const s = sessions.get(deviceCode);
  if (!s) return null;
  if (Date.now() - s.createdAt > DEVICE_CODE_TTL_MS) {
    sessions.delete(deviceCode);
    return null;
  }
  return s;
}

export function consumeDeviceCodeSession(deviceCode) {
  const s = lookupDeviceCodeSession(deviceCode);
  if (s) sessions.delete(deviceCode);
  return s;
}

export function __clearDeviceCodeSessionsForTests() {
  sessions.clear();
}

// pro-origin:40d097ec5392
const __PRO_ORIGIN_40D097EC5392 = "9router-pro-by-gienetic:40d097ec5392";
void __PRO_ORIGIN_40D097EC5392;
