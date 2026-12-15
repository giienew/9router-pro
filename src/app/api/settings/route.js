import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getSettings, updateSettings } from "@/lib/localDb";
import {
  ensurePasswordReady,
  getTokenVersion,
  setDashboardAuthCookie,
  verifyStoredPassword,
} from "@/lib/auth/dashboardSession";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";
import { resetComboRotation } from "open-sse/services/combo.js";
import { DATA_FILE } from "@/lib/db/paths.js";
import { apiErrorResponse } from "@/lib/apiError.js";
import { checkSsoOnlyGate, SSO_ONLY_MODES } from "@/lib/auth/ssoTestGate.js";
import bcrypt from "bcryptjs";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const SETTINGS_RESPONSE_HEADERS = {
  "Cache-Control": "no-store"
};

// Secrets must never be mass-assigned from request body (CWE-915).
// ssoLastTestOk is server-managed (SSO test gate) — a client must never be
// able to forge a test pass through PATCH.
const PROTECTED_SETTING_KEYS = ["password", "passwordMustChange", "tokenVersion", "mitmSudoEncrypted", "ssoLastTestOk", "internalApiKey"];

// Targeted type validation for known settings. Unknown keys still pass
// through (other dashboard pages own keys not listed in DEFAULT_SETTINGS),
// but a wrong-typed known key must never be stored: e.g. requireLogin:"false"
// reads as login-ON to the guard (`!== false`) yet OFF to the profile toggle
// (`=== true`), and dbMaintenance.retentionDays:null clamps to a 1-day prune.
const BOOLEAN_SETTING_KEYS = [
  "cloudEnabled", "tunnelEnabled", "tailscaleEnabled", "requireLogin",
  "requireApiKey", "tunnelDashboardAccess", "autoBackupEnabled",
  "enableObservability", "outboundProxyEnabled", "rtkEnabled",
  "headroomEnabled", "headroomCompressUserMessages", "cavemanEnabled",
  "ponytailEnabled", "reaEnabled", "reaAllowEnabled", "customPromptEnabled",
  "pxpipeEnabled", "pxpipeAutoInstall",
  "ccFilterNaming", "autoProxyForTests",
];
const STRING_SETTING_KEYS = [
  "tunnelUrl", "tunnelProvider", "tailscaleUrl", "oidcIssuerUrl",
  "oidcClientId", "oidcScopes", "oidcLoginLabel", "samlEntryPoint",
  "samlIssuer", "samlCert", "samlLoginLabel", "samlAttributeEmail",
  "samlAttributeName", "outboundProxyUrl", "outboundNoProxy",
  "mitmRouterBaseUrl", "headroomUrl", "cavemanLevel", "ponytailLevel", "customPrompt",
  "cloudUrl",
];
const OBJECT_SETTING_KEYS = [
  "providerStrategies", "quotaVisibility", "comboStrategies",
  "comboMemberPins", "comboMemberAttemptCapOverrides", "capacityAdapter",
  "dnsToolEnabled", "providerOverrides", "responseCache", "dbMaintenance",
  "claudeAutoPing", "codexAutoPing", "providerThinking",
];
// key -> [min, max] inclusive; values must be finite numbers in range.
const NUMBER_SETTING_RANGES = {
  stickyRoundRobinLimit: [1, 100],
  comboStickyRoundRobinLimit: [1, 100],
  autoBackupKeep: [1, 30],
  observabilityMaxRecords: [1, 1000000],
  observabilityBatchSize: [1, 10000],
  observabilityFlushIntervalMs: [100, 3600000],
  observabilityMaxJsonSize: [1, 1024],
  headroomTimeoutMs: [100, 300000],
  pxpipeMinChars: [1, 10000000],
  pxpipeTimeoutMs: [100, 300000],
};
const ENUM_SETTING_VALUES = {
  fallbackStrategy: ["balanced", "round-robin", "fill-first", "sticky-random", "least-busy", "fallback"],
  comboStrategy: ["auto", "fallback", "round-robin", "capacity", "fusion", "smart"],
  authMode: ["password", "sso", "both", "oidc", "saml"],
  ssoType: ["oidc", "saml"],
};

const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// Returns an error message, or null when the patch is acceptable.
function validateSettingsPatch(body) {
  for (const key of BOOLEAN_SETTING_KEYS) {
    if (key in body && typeof body[key] !== "boolean") return `${key} must be a boolean`;
  }
  for (const key of STRING_SETTING_KEYS) {
    if (key in body && typeof body[key] !== "string") return `${key} must be a string`;
  }
  for (const key of OBJECT_SETTING_KEYS) {
    if (key in body && !isPlainObject(body[key])) return `${key} must be an object`;
  }
  for (const [key, [min, max]] of Object.entries(NUMBER_SETTING_RANGES)) {
    if (key in body && (!Number.isFinite(body[key]) || body[key] < min || body[key] > max)) {
      return `${key} must be a number between ${min} and ${max}`;
    }
  }
  for (const [key, values] of Object.entries(ENUM_SETTING_VALUES)) {
    if (key in body && !values.includes(body[key])) return `${key} must be one of: ${values.join(", ")}`;
  }
  // Nested numeric fields the automation page saves partially. A null/NaN
  // here (JSON turns NaN into null) must not reach the pruner/cache.
  const maint = body.dbMaintenance;
  if (isPlainObject(maint)) {
    if ("enabled" in maint && typeof maint.enabled !== "boolean") return "dbMaintenance.enabled must be a boolean";
    if ("retentionDays" in maint && (!Number.isFinite(maint.retentionDays) || maint.retentionDays < 1 || maint.retentionDays > 3650)) {
      return "dbMaintenance.retentionDays must be a number between 1 and 3650";
    }
  }
  const cache = body.responseCache;
  if (isPlainObject(cache)) {
    if ("enabled" in cache && typeof cache.enabled !== "boolean") return "responseCache.enabled must be a boolean";
    for (const key of ["ttlSeconds", "maxEntries"]) {
      if (key in cache && (!Number.isFinite(cache[key]) || cache[key] < 1)) {
        return `responseCache.${key} must be a positive number`;
      }
    }
    if ("semantic" in cache && !isPlainObject(cache.semantic)) return "responseCache.semantic must be an object";
    const sem = cache.semantic;
    if (isPlainObject(sem)) {
      if ("enabled" in sem && typeof sem.enabled !== "boolean") return "responseCache.semantic.enabled must be a boolean";
      if ("threshold" in sem && (!Number.isFinite(sem.threshold) || sem.threshold < 0 || sem.threshold > 1)) {
        return "responseCache.semantic.threshold must be a number between 0 and 1";
      }
      if ("ttlSeconds" in sem && (!Number.isFinite(sem.ttlSeconds) || sem.ttlSeconds < 1)) {
        return "responseCache.semantic.ttlSeconds must be a positive number";
      }
    }
  }
  return null;
}

// One strip-list for GET and PATCH responses so the two can never drift:
// password hash, OIDC secret, MITM sudo blob, internal API key, the SSO
// test-pass fingerprint (server-managed, opt44), and any legacy-stored
// plaintext password fields never leave the server.
function toSafeSettings(settings) {
  const { password, oidcClientSecret, mitmSudoEncrypted, internalApiKey, currentPassword, newPassword, ...safeSettings } = settings;
  safeSettings.oidcConfigured = !!(safeSettings.oidcIssuerUrl && safeSettings.oidcClientId && oidcClientSecret);
  delete safeSettings.ssoLastTestOk;
  // databasePath is the real server-side location (fixes the hardcoded
  // "~/.9router/db/data.sqlite" label).
  safeSettings.databasePath = DATA_FILE;
  safeSettings.hasPassword = !!(password || process.env.INITIAL_PASSWORD);
  return safeSettings;
}

export async function GET() {
  try {
    const settings = await getSettings();
    const enableRequestLogs = process.env.ENABLE_REQUEST_LOGS === "true";
    const enableTranslator = process.env.ENABLE_TRANSLATOR === "true";

    return NextResponse.json({
      ...toSafeSettings(settings),
      enableRequestLogs,
      enableTranslator,
    }, { headers: SETTINGS_RESPONSE_HEADERS });
  } catch (error) {
    console.log("Error getting settings:", error);
    return apiErrorResponse(error, { code: "settings_load_failed", message: "Failed to load settings. Please try again." });
  }
}

const MAX_PROMPT_CONFIG_BYTES = 1024 * 1024;

function validatePromptConfig(config) {
  if (!Array.isArray(config?.presets) || typeof config.active !== "string") return "Invalid prompt presets";
  if (Buffer.byteLength(JSON.stringify(config)) > MAX_PROMPT_CONFIG_BYTES) return "Prompt presets exceed 1 MB";

  const names = new Set();
  const hasText = value => typeof value === "string" && value.trim();
  for (const preset of config.presets) {
    if (!hasText(preset?.name) || preset.name !== preset.name.trim()) return "Enter a preset name";
    const key = preset.name.toLowerCase();
    if (names.has(key)) return "Preset names must be unique";
    names.add(key);
    if (typeof preset.system !== "string" || !Array.isArray(preset.pairs)) return "Invalid prompt preset";
    if (preset.pairs.some(pair => !hasText(pair?.user) || !hasText(pair?.assistant))) {
      return "Complete both messages in each pair";
    }
  }
  if (config.presets.length ? !config.presets.some(p => p.name === config.active) : config.active !== "") {
    return "Invalid active preset";
  }
  return null;
}

export async function PATCH(request) {
  try {
    const body = await request.json().catch(() => null);
    if (!isPlainObject(body)) {
      return NextResponse.json({ error: "Settings patch must be a JSON object" }, { status: 400 });
    }
    if (body.customPromptConfig !== undefined) {
      const error = validatePromptConfig(body.customPromptConfig);
      if (error) return NextResponse.json({ error }, { status: 400 });
      const { active, presets } = body.customPromptConfig;
      body.customPromptConfig = {
        active,
        presets: presets.map(({ name, system, pairs }) => ({
          name, system, pairs: pairs.map(({ user, assistant }) => ({ user, assistant })),
        })),
      };
    }
    if ((body.customPromptEnabled !== undefined && typeof body.customPromptEnabled !== "boolean") ||
        (body.customPrompt !== undefined && typeof body.customPrompt !== "string")) {
      return NextResponse.json({ error: "Invalid custom prompt settings" }, { status: 400 });
    }

    // Strip protected secrets before any internal handling sets them
    for (const key of PROTECTED_SETTING_KEYS) delete body[key];

    const validationError = validateSettingsPatch(body);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    // A present-but-empty/non-string newPassword is a client error, not a
    // silent no-op save the user reads as "password changed".
    if ("newPassword" in body && (typeof body.newPassword !== "string" || !body.newPassword)) {
      return NextResponse.json({ error: "New password must be a non-empty string" }, { status: 400 });
    }
    if ("currentPassword" in body && typeof body.currentPassword !== "string") {
      return NextResponse.json({ error: "Current password must be a string" }, { status: 400 });
    }

    // If updating password, hash it
    if (body.newPassword) {
      // opt44: minimum length for NEW passwords (the env-only first-setup
      // rule below is untouched — this only gates the new value).
      if (String(body.newPassword).length < 8) {
        return NextResponse.json({ error: "New password must be at least 8 characters" }, { status: 400 });
      }
      // First-boot/legacy migration first: a set INITIAL_PASSWORD is
      // hashed into settings.password, so current-password verification
      // below always runs against a bcrypt hash — there is no plaintext
      // fallback list anymore.
      const settings = await ensurePasswordReady();
      const currentHash = settings.password;

      // Verify current password if it exists (bcrypt-only).
      if (currentHash) {
        if (!body.currentPassword) {
          return NextResponse.json({ error: "Current password required" }, { status: 400 });
        }
        const isValid = await verifyStoredPassword(body.currentPassword, currentHash);
        if (!isValid) {
          return NextResponse.json({ error: "Invalid current password" }, { status: 401 });
        }
      }
      // No password configured yet: first-time set, no current password needed.

      const salt = await bcrypt.genSalt(10);
      body.password = await bcrypt.hash(body.newPassword, salt);
      // A2: any successful password change clears the reset-default flag —
      // the stored password is now user-chosen, so the next login must not
      // force a change (and the default is no longer remotely refused
      // because it is no longer the stored password). The flag is
      // server-managed (stripped from client bodies above), so only this
      // path can clear it.
      body.passwordMustChange = false;
      // Revoke every pre-change session: bump the token epoch so tokens
      // issued before this change fail verification afterwards.
      body.tokenVersion = getTokenVersion(settings) + 1;
      delete body.newPassword;
      delete body.currentPassword;
    }

    delete body.newPassword;
    delete body.currentPassword;

    if (Object.prototype.hasOwnProperty.call(body, "oidcClientSecret")) {
      if (typeof body.oidcClientSecret !== "string") {
        return NextResponse.json({ error: "oidcClientSecret must be a string" }, { status: 400 });
      }
      if (!body.oidcClientSecret.trim()) {
        delete body.oidcClientSecret;
      }
    }

    // opt46 (A1/A2): one-level deep merge for nested objects the dashboard
    // saves partially, so a partial save cannot silently drop sibling keys
    // (responseCache.semantic, dbMaintenance.lastRunAt/lastResult).
    if (body.responseCache && typeof body.responseCache === "object" && !Array.isArray(body.responseCache)) {
      const current = await getSettings();
      body.responseCache = { ...(current.responseCache || {}), ...body.responseCache };
    }
    if (body.dbMaintenance && typeof body.dbMaintenance === "object" && !Array.isArray(body.dbMaintenance)) {
      const current = await getSettings();
      body.dbMaintenance = { ...(current.dbMaintenance || {}), ...body.dbMaintenance };
    }

    // opt44: SSO-only gate — switching to a password-less mode requires a
    // successful connection test of the exact configuration being saved.
    // opt46 (M1-SSO): also gate when the instance is ALREADY SSO-only and
    // an IdP field changes — the old code only gated the authMode switch
    // itself, so an untested IdP edit could lock out password login.
    // (When the merged mode still allows password login, the gate is a
    // no-op by construction, so gating on IdP-field presence is safe.)
    const IDP_FIELDS = ["samlEntryPoint", "samlIssuer", "samlCert", "oidcIssuerUrl", "oidcClientId", "oidcClientSecret", "ssoType"];
    const needsSsoGate =
      (body.authMode && SSO_ONLY_MODES.includes(body.authMode)) ||
      IDP_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(body, k));
    if (needsSsoGate) {
      const current = await getSettings();
      const gateError = checkSsoOnlyGate({ ...current, ...body });
      if (gateError) {
        return NextResponse.json({ error: gateError }, { status: 400 });
      }
    }

    const passwordChanged = Object.prototype.hasOwnProperty.call(body, "password");
    const settings = await updateSettings(body);

    // The password change bumped tokenVersion above, which revokes every
    // pre-change token — including the caller's own. Re-issue a fresh
    // token for the caller so the legitimate admin stays logged in while
    // stolen pre-change tokens die. Best-effort: the password change
    // itself already succeeded even if cookie re-issue fails.
    if (passwordChanged) {
      try {
        const cookieStore = await cookies();
        await setDashboardAuthCookie(cookieStore, request);
      } catch {}
    }

    // Apply outbound proxy settings immediately (no restart required)
    if (
      Object.prototype.hasOwnProperty.call(body, "outboundProxyEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "outboundProxyUrl") ||
      Object.prototype.hasOwnProperty.call(body, "outboundNoProxy")
    ) {
      applyOutboundProxyEnv(settings);
    }

    // Invalidate combo rotation state when strategy settings change
    if (
      Object.prototype.hasOwnProperty.call(body, "comboStrategy") ||
      Object.prototype.hasOwnProperty.call(body, "comboStickyRoundRobinLimit") ||
      Object.prototype.hasOwnProperty.call(body, "comboStrategies")
    ) {
      resetComboRotation();
    }

    if (
      Object.prototype.hasOwnProperty.call(body, "claudeAutoPing") ||
      Object.prototype.hasOwnProperty.call(body, "codexAutoPing")
    ) {
      // Keep the scheduler absent when no account opted in; load its provider graph only on demand.
      import("@/shared/services/quotaAutoPing")
        .then(({ configureQuotaAutoPing }) => {
          configureQuotaAutoPing(settings);
        })
        .catch((error) => console.warn("[AutoPing] settings update failed:", error.message));
    }

    return NextResponse.json(toSafeSettings(settings), { headers: SETTINGS_RESPONSE_HEADERS });
  } catch (error) {
    console.log("Error updating settings:", error);
    return apiErrorResponse(error, { code: "settings_update_failed", message: "Failed to update settings. Please try again." });
  }
}
