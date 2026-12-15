// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Secure-cookie policy for auth cookies (audit item 6e, pro.29; issue #6).
// AUTH_COOKIE_SECURE=true/false forces the flag on/off. Unset = auto:
// Secure only when the request actually arrived over HTTPS (direct TLS, or
// a reverse proxy reporting x-forwarded-proto: https — the same header the
// OIDC/SAML origin helpers already trust). Forcing Secure on a plain-HTTP
// deployment (Docker/Easypanel reached by IP:port, LAN) makes browsers
// silently drop the session cookie: login succeeds server-side, then
// /dashboard bounces back to /login with no error shown (issue #6). A
// cookie the browser refuses to store protects nothing, and on plain HTTP
// the password already crossed the wire unencrypted — so auto follows the
// transport, and HTTPS deployments keep the flag on.
export function shouldSetSecureCookie(request) {
  const forced = process.env.AUTH_COOKIE_SECURE;
  if (forced === "true") return true;
  if (forced === "false") return false;
  return isHttpsRequest(request);
}

function isHttpsRequest(request) {
  const forwarded = request?.headers?.get?.("x-forwarded-proto");
  if (forwarded) {
    return String(forwarded).split(",")[0].trim().toLowerCase() === "https";
  }
  try {
    return new URL(request?.url).protocol === "https:";
  } catch {
    return false;
  }
}

// pro-origin:4bf719e5fae5
const __PRO_ORIGIN_4BF719E5FAE5 = "9router-pro-by-gienetic:4bf719e5fae5";
void __PRO_ORIGIN_4BF719E5FAE5;
