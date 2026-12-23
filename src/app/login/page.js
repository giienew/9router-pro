"use client";

import { useState, useEffect, useRef } from "react";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Input from "@/shared/components/Input";
import ModderSocials from "@/shared/components/ModderSocials";

// SSO routes redirect back here with ?error=<code>. Known codes get a
// human sentence; anything else is shown only as a short code, never as
// raw server/IdP text (which can carry internal detail).
const SSO_ERROR_MESSAGES = {
  oidc_not_configured: "OIDC sign-in is not configured on this server. Use password login or finish the OIDC setup in Settings.",
  saml_not_configured: "SAML SSO is not configured on this server. Use password login or finish the SAML setup in Settings.",
  oidc_missing_code: "OIDC sign-in did not return an authorization code. Please try again.",
  oidc_invalid_state: "OIDC sign-in expired or was started in another tab. Please try again.",
  oidc_start_failed: "Could not start OIDC sign-in. Check the provider configuration, then try again.",
  oidc_callback_failed: "OIDC sign-in failed. Please try again.",
  saml_missing_response: "SAML sign-in did not return a response. Please try again.",
  saml_start_failed: "Could not start SAML sign-in. Check the provider configuration, then try again.",
  saml_acs_failed: "SAML sign-in failed. Please try again.",
  access_denied: "Sign-in was cancelled or denied at the identity provider.",
};

function ssoErrorMessage(raw) {
  if (!raw) return "";
  if (SSO_ERROR_MESSAGES[raw]) return SSO_ERROR_MESSAGES[raw];
  // SAML ACS lockout arrives as a full sentence with the wait time.
  if (/^Too many failed attempts\. Try again in \d+s\.$/.test(raw)) return raw;
  if (/^[a-zA-Z0-9_.-]{1,64}$/.test(raw)) return `SSO sign-in failed (${raw}). Please try again.`;
  return "SSO sign-in failed. Please try again.";
}

// res.json() throws on non-JSON bodies (proxy 502 pages, empty bodies).
async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

// Error bodies come in two shapes: { error: "text" } from the auth routes
// and { error: { code, message } } from apiErrorResponse. Rendering the
// object form as a React child crashes the page, so normalize to a string.
function errorMessage(data, fallback, status) {
  const err = data?.error;
  if (typeof err === "string" && err) return err;
  if (err && typeof err.message === "string" && err.message) return err.message;
  return status ? `${fallback} (HTTP ${status})` : fallback;
}

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [resetHint, setResetHint] = useState("");
  const [retryAfter, setRetryAfter] = useState(0);
  const [loading, setLoading] = useState(false);
  const [hasPassword, setHasPassword] = useState(null);
  const [statusCheckFailed, setStatusCheckFailed] = useState(false);
  const [authMode, setAuthMode] = useState("password");
  const [ssoType, setSsoType] = useState("oidc");
  const [oidcConfigured, setOidcConfigured] = useState(false);
  const [oidcLoginLabel, setOidcLoginLabel] = useState("Sign in with OIDC");
  const [samlConfigured, setSamlConfigured] = useState(false);
  const [samlLoginLabel, setSamlLoginLabel] = useState("Sign in with SAML SSO");
  const [mustChange, setMustChange] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [ssoRedirecting, setSsoRedirecting] = useState(false);
  // State updates are async; a ref blocks a second submit (double Enter,
  // double tap) before the disabled button re-renders.
  const inFlightRef = useRef(false);

  // Countdown for rate-limit
  useEffect(() => {
    if (retryAfter <= 0) return;
    const id = setInterval(() => setRetryAfter((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, [retryAfter]);

  // Surface SSO failures redirected back as /login?error=... and strip the
  // parameter so a refresh or shared link does not replay a stale error.
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("error");
    if (!raw) return;
    setError(ssoErrorMessage(raw));
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  // The form stays disabled while navigating away after a successful
  // login/SSO redirect; a bfcache restore (back button) must revive it.
  useEffect(() => {
    const onPageShow = (e) => {
      if (!e.persisted) return;
      inFlightRef.current = false;
      setLoading(false);
      setSsoRedirecting(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function checkAuth() {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      try {
        const res = await fetch("/api/auth/status", {
          signal: controller.signal,
          cache: "no-store",
        });
        const data = res.ok ? await readJson(res) : null;

        if (cancelled) return;
        if (data && data.statusError !== true) {
          if (data.authenticated === true || data.requireLogin === false) {
            window.location.assign("/dashboard");
            return;
          }
          setHasPassword(!!data.hasPassword);
          setAuthMode(data.authMode || "password");
          setTotpEnabled(data.totpEnabled === true);
          setSsoType(data.ssoType || "oidc");
          setOidcConfigured(data.oidcConfigured === true);
          setOidcLoginLabel(data.oidcLoginLabel || "Sign in with OIDC");
          setSamlConfigured(data.samlConfigured === true);
          setSamlLoginLabel(data.samlLoginLabel || "Sign in with SAML SSO");
        } else {
          // Status unknown (non-OK, non-JSON, or the route's fail-closed
          // fallback): keep the password form reachable, but say so
          // instead of silently pretending this is a password-only server
          // (SSO/TOTP state below may be wrong until this succeeds).
          setHasPassword(true);
          setStatusCheckFailed(true);
        }
      } catch (err) {
        if (cancelled) return;
        setHasPassword(true);
        setStatusCheckFailed(true);
      } finally {
        clearTimeout(timeoutId);
      }
    }
    checkAuth();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLogin = async (e) => {
    e.preventDefault();
    if (inFlightRef.current || retryAfter > 0) return;
    inFlightRef.current = true;
    setLoading(true);
    setError("");
    setResetHint("");

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, totpCode: totpEnabled ? totpCode : undefined }),
      });
      const data = await readJson(res);

      if (res.ok && data?.mustChangePassword) {
        setMustChange(true);
        inFlightRef.current = false;
        setLoading(false);
        return;
      }
      if (res.ok && data?.success === true) {
        // Keep the form disabled while navigating; re-enabling here would
        // let a second submit fire against the fresh session.
        window.location.assign("/dashboard");
        return;
      }
      if (res.ok && !data) {
        // 200 with an unreadable body: the session cookie may already be
        // set. Reload through the dashboard guard instead of claiming the
        // login failed — it bounces back here if there is no session.
        window.location.assign("/dashboard");
        return;
      }
      setError(errorMessage(data, "Login failed. Please try again.", res.status));
      if (typeof data?.resetHint === "string") setResetHint(data.resetHint);
      const retry = Number(data?.retryAfter);
      if (Number.isFinite(retry) && retry > 0) setRetryAfter(Math.ceil(retry));
      inFlightRef.current = false;
      setLoading(false);
    } catch (err) {
      setError("Could not reach the server. Check your connection and try again.");
      inFlightRef.current = false;
      setLoading(false);
    }
  };

  // Force a new password before entering the dashboard (default + remote).
  const handleSetNewPassword = async (e) => {
    e.preventDefault();
    if (inFlightRef.current) return;
    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword === password) {
      setError("New password must be different from the current (default) password.");
      return;
    }
    inFlightRef.current = true;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: password, newPassword }),
      });
      if (res.ok) {
        window.location.assign("/dashboard");
        return;
      }
      const data = await readJson(res);
      setError(errorMessage(data, "Failed to set password. Please try again.", res.status));
      inFlightRef.current = false;
      setLoading(false);
    } catch (err) {
      setError("Could not reach the server. Check your connection and try again.");
      inFlightRef.current = false;
      setLoading(false);
    }
  };

  const handleOidcLogin = () => {
    if (ssoRedirecting) return;
    setSsoRedirecting(true);
    window.location.href = "/api/auth/oidc/start";
  };

  const handleSamlLogin = () => {
    if (ssoRedirecting) return;
    setSsoRedirecting(true);
    window.location.href = "/api/auth/saml/start";
  };

  const isSsoEnabled = ["sso", "oidc", "saml", "both"].includes(authMode);
  const activeSsoType = ssoType || (authMode === "saml" ? "saml" : "oidc");

  const samlAvailable = isSsoEnabled && activeSsoType === "saml" && samlConfigured;
  const oidcAvailable = isSsoEnabled && activeSsoType === "oidc" && oidcConfigured;
  const ssoAvailable = samlAvailable || oidcAvailable;

  const passwordAvailable = authMode === "password" || authMode === "both" || !ssoAvailable;

  // Show loading state while checking password
  if (hasPassword === null) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-bg p-4">
        <div className="text-center" role="status" aria-live="polite">
          <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-primary" aria-hidden="true"></div>
          <p className="text-text-muted mt-4">Loading...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex items-center justify-center bg-bg p-4 relative overflow-hidden">
      {/* Faint grid background */}
      <div className="landing-grid absolute inset-0 pointer-events-none" aria-hidden="true" />
      <div className="relative z-10 w-full max-w-md">
        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold text-primary mb-1">9Router Pro</h1>
          <p className="mb-2 text-xs text-text-subtle">
            Modder by <span className="font-semibold text-brand-500">Gienetic</span>
          </p>
          <div className="mb-3 flex items-center justify-center">
            <ModderSocials />
          </div>
          <p className="text-text-muted">
            {samlAvailable
              ? "Sign in with SAML 2.0 Single Sign-On"
              : oidcAvailable
              ? "Sign in with your OIDC provider to access the dashboard"
              : "Enter your password to access the dashboard"}
          </p>
        </div>

        <Card>
          <div className="flex flex-col gap-4">
            {error && (
              <p id="login-error" role="alert" className="text-sm text-red-600 dark:text-red-400 text-center">
                {error}
              </p>
            )}
            {statusCheckFailed && !mustChange && (
              <p role="status" className="text-xs text-amber-600 dark:text-amber-400 text-center">
                Could not verify the sign-in options with the server, so SSO or authenticator prompts may be missing below. Password login may still work; if it fails, check that the server is running.
              </p>
            )}

            {mustChange ? (
              <form onSubmit={handleSetNewPassword} className="flex flex-col gap-4">
                <p className="text-sm text-amber-600 dark:text-amber-400 text-center">
                  Set a new password before accessing the dashboard remotely.
                </p>
                <div className="flex flex-col gap-2">
                  <label htmlFor="login-new-password" className="text-sm font-medium">New password</label>
                  <Input
                    id="login-new-password"
                    type="password"
                    placeholder="Enter new password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? "login-error login-new-password-hint" : "login-new-password-hint"}
                    autoFocus
                  />
                  <p id="login-new-password-hint" className="text-xs text-text-muted">
                    At least 8 characters, and different from the current password.
                  </p>
                </div>
                <Button type="submit" variant="primary" className="w-full min-h-11" loading={loading} disabled={newPassword.length < 8}>
                  Set password
                </Button>
              </form>
            ) : (
              <>
                {samlAvailable && (
                  <Button type="button" variant="primary" className="w-full min-h-11" onClick={handleSamlLogin} disabled={ssoRedirecting} aria-busy={ssoRedirecting}>
                    {samlLoginLabel}
                  </Button>
                )}

                {oidcAvailable && (
                  <Button type="button" variant="primary" className="w-full min-h-11" onClick={handleOidcLogin} disabled={ssoRedirecting} aria-busy={ssoRedirecting}>
                    {oidcLoginLabel}
                  </Button>
                )}

                {ssoAvailable && passwordAvailable && <div className="h-px bg-border/60" aria-hidden="true" />}

                {passwordAvailable && (
                  <form onSubmit={handleLogin} className="flex flex-col gap-4">
                    {isSsoEnabled && !ssoAvailable && (
                      <p className="text-xs text-amber-600 dark:text-amber-400 text-center">
                        {activeSsoType === "saml" ? "SAML SSO" : "OIDC"} login is enabled, but configuration is incomplete. Password login is still available for recovery.
                      </p>
                    )}

                    {authMode === "both" && ssoAvailable && (
                      <p className="text-xs text-text-muted text-center">
                        Password and {activeSsoType === "saml" ? "SAML SSO" : "OIDC"} login are both enabled.
                      </p>
                    )}

                    <div className="flex flex-col gap-2">
                      <label htmlFor="login-password" className="text-sm font-medium">Password</label>
                      <Input
                        id="login-password"
                        type="password"
                        placeholder="Enter password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        autoComplete="current-password"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? "login-error" : undefined}
                        autoFocus={!ssoAvailable}
                      />
                      {retryAfter > 0 && (
                        <p className="text-xs text-amber-600 dark:text-amber-400">
                          Locked. Retry in <span className="font-mono">{retryAfter}s</span>.
                        </p>
                      )}
                      {resetHint && (
                        <p className="text-xs text-text-muted">
                          Forgot password? Open <code className="bg-sidebar px-1 rounded">9router</code> CLI on the host → <b>Settings</b> → <b>Reset Password to Default</b>.
                        </p>
                      )}
                    </div>

                    {totpEnabled && (
                      <div className="flex flex-col gap-2">
                        <label htmlFor="login-totp" className="text-sm font-medium">Authenticator code</label>
                        <Input
                          id="login-totp"
                          type="text"
                          placeholder="6-digit code or backup code (XXXX-XXXX)"
                          value={totpCode}
                          onChange={(e) => setTotpCode(e.target.value)}
                          required
                          autoComplete="one-time-code"
                          autoCapitalize="characters"
                          autoCorrect="off"
                          spellCheck={false}
                          aria-invalid={error ? true : undefined}
                          aria-describedby={error ? "login-error" : undefined}
                        />
                      </div>
                    )}

                    <Button
                      type="submit"
                      variant="primary"
                      className="w-full min-h-11"
                      loading={loading}
                      disabled={retryAfter > 0 || ssoRedirecting}
                    >
                      {retryAfter > 0 ? `Wait ${retryAfter}s` : "Login"}
                    </Button>

                    {!resetHint && (
                      <p className="text-xs text-center text-text-muted mt-2">
                        Forgot your password? Reset it from the host via the 9Router CLI → Settings → Reset Password to Default.
                      </p>
                    )}
                    {hasPassword === false && (
                      <p className="text-xs text-center text-amber-600 dark:text-amber-400">
                        First install? Log in with the default password 9routerpro, then set your own password.
                      </p>
                    )}
                  </form>
                )}
              </>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
