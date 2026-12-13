import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  ensurePasswordReady,
  isDefaultPasswordPending,
  setDashboardAuthCookie,
  verifyStoredPassword,
} from "@/lib/auth/dashboardSession";
import { isLocalRequest } from "@/dashboardGuard";
import { isOidcConfigured } from "@/lib/auth/oidc";
import { isSamlConfigured } from "@/lib/auth/saml.js";
import { checkLock, recordFail, recordSuccess, getClientIp } from "@/lib/auth/loginLimiter";
import { isTotpEnabled, verifyTotp, consumeBackupCode, getTotpConfig } from "@/lib/auth/totp.js";
import { getAdapter } from "@/lib/db/driver.js";
import { apiErrorResponse } from "@/lib/apiError.js";
import { recordSecurityEvent } from "@/lib/trustEvents.js";

const RESET_HINT = "Forgot password? Reset to default via 9Router CLI → Settings → Reset Password to Default.";
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function hostnameOf(url) {
  // A malformed stored tunnel/tailscale URL must not 500 every login.
  try {
    return url ? new URL(url).hostname.toLowerCase() : "";
  } catch {
    return "";
  }
}

function isTunnelRequest(request, settings) {
  const host = (request.headers.get("host") || "").split(":")[0].toLowerCase();
  const tunnelHost = hostnameOf(settings.tunnelUrl);
  const tailscaleHost = hostnameOf(settings.tailscaleUrl);
  return (tunnelHost && host === tunnelHost) || (tailscaleHost && host === tailscaleHost);
}

export async function POST(request) {
  try {
    const ip = getClientIp(request);
    // R3: security audit log (fire-and-forget, never blocks sign-in).
    const audit = (event, detail) => {
      getAdapter()
        .then((db) => recordSecurityEvent(db, { event, ip, userAgent: request.headers.get("user-agent") || null, detail }))
        .catch(() => {});
    };
    const lock = checkLock(ip);
    if (lock.locked) {
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${lock.retryAfter}s. ${RESET_HINT}`, retryAfter: lock.retryAfter, resetHint: RESET_HINT },
        { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(lock.retryAfter) } }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Request body must be a JSON object" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    const { password, totpCode } = body;
    // First-boot/legacy migration: a set INITIAL_PASSWORD is hashed into
    // settings.password, and a legacy plaintext stored value is re-hashed
    // in place, before any verification happens. After this point the only
    // verification path is bcrypt against the stored hash — there is no
    // default password and no plaintext fallback.
    const settings = await ensurePasswordReady();

    // Block login via tunnel/tailscale if dashboard access is disabled
    if (isTunnelRequest(request, settings) && settings.tunnelDashboardAccess !== true) {
      return NextResponse.json({ error: "Dashboard access via tunnel is disabled" }, { status: 403, headers: NO_STORE_HEADERS });
    }

    if (settings.authMode === "sso" || settings.authMode === "saml" || settings.authMode === "oidc") {
      const ssoType = settings.ssoType || (settings.authMode === "saml" ? "saml" : "oidc");
      if (ssoType === "saml" && isSamlConfigured(settings)) {
        return NextResponse.json({ error: "Password login is disabled. Use SAML SSO sign in." }, { status: 403, headers: NO_STORE_HEADERS });
      }
      if (ssoType === "oidc" && isOidcConfigured(settings)) {
        return NextResponse.json({ error: "Password login is disabled. Use OIDC sign in." }, { status: 403, headers: NO_STORE_HEADERS });
      }
    }

    const isValid = await verifyStoredPassword(password, settings.password);

    if (isValid) {
      // A2: the reset default is a known password, so it is local-only by
      // design — a remote login with it is refused (403, no session, and
      // the attempt counts toward lockout), exactly like the historic
      // default-password refusal. The owner must log in from the host and
      // set a real password first. A user-chosen password (flag clear) is
      // unaffected and still works remotely.
      const mustChange = isDefaultPasswordPending(settings);
      if (mustChange && !isLocalRequest(request)) {
        const { remainingBeforeLock } = recordFail(ip);
        audit("login-failed", "Default password rejected for remote login");
        return NextResponse.json(
          { error: `The default password cannot be used to log in remotely. Log in from the host and set a new password first. ${remainingBeforeLock} attempt(s) left before lockout.`, remainingBeforeLock, resetHint: RESET_HINT },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }

      // TOTP second factor (password login only): no session cookie is
      // issued until the code passes. A backup code (XXXX-XXXX) works in
      // place of a TOTP code and is consumed on use.
      const totpEnabled = await isTotpEnabled();
      if (totpEnabled) {
        const code = String(totpCode || "").trim();
        let totpOk = false;
        if (code.includes("-")) {
          totpOk = await consumeBackupCode(code);
        } else if (code) {
          const cfg = await getTotpConfig();
          totpOk = verifyTotp(cfg.secret, code);
        }
        if (!totpOk) {
          const { remainingBeforeLock } = recordFail(ip);
          audit("login-failed", "TOTP code rejected");
          return NextResponse.json(
            { error: `Invalid authenticator code. ${remainingBeforeLock} attempt(s) left before lockout.`, remainingBeforeLock, totpRequired: true },
            { status: 401, headers: NO_STORE_HEADERS }
          );
        }
      }

      recordSuccess(ip);

      const cookieStore = await cookies();
      await setDashboardAuthCookie(cookieStore, request);
      audit("login", totpEnabled ? "Password + TOTP verified" : "Password verified");

      return NextResponse.json({ success: true, mustChangePassword: mustChange }, { headers: NO_STORE_HEADERS });
    }

    const { remainingBeforeLock } = recordFail(ip);
    const postLock = checkLock(ip);
    if (postLock.locked) {
      return NextResponse.json(
        { error: `Too many failed attempts. Try again in ${postLock.retryAfter}s. ${RESET_HINT}`, retryAfter: postLock.retryAfter, resetHint: RESET_HINT },
        { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(postLock.retryAfter) } }
      );
    }
    audit("login-failed", "Password rejected");
    return NextResponse.json(
      { error: `Invalid password. ${remainingBeforeLock} attempt(s) left before lockout.`, remainingBeforeLock },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    return apiErrorResponse(error, { code: "login_failed", message: "Login failed. Please try again." });
  }
}
