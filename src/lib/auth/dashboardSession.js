import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR } from "@/lib/dataDir";
import { getSettings, updateSettings } from "@/lib/localDb";
import { shouldSetSecureCookie } from "./secureCookie.js";

const SESSION_MAX_AGE_SEC = 24 * 60 * 60;

// A stored dashboard password is ALWAYS a bcrypt hash. Anything else in
// settings.password is a legacy plaintext value awaiting migration (see
// ensurePasswordReady) — it must never verify as-is.
const BCRYPT_HASH_RE = /^\$2[ab]\$\d{2}\$[./A-Za-z0-9]{53}$/;

// The one known default dashboard password (pro.32 audit A2). It is the
// value the CLI "Reset Password to Default" promises, so it lives here as
// the single server-side source of truth — the CLI copy in
// cli/src/cli/menus/settings.js (DEFAULT_PASSWORD) must match it exactly.
// It is NEVER returned by any API response; only its bcrypt hash is stored.
// A login with it is only usable locally and always forces a change
// (settings.passwordMustChange) — see login route + isDefaultPasswordPending.
export const DEFAULT_DASHBOARD_PASSWORD = "123456";

// True while the stored password is the reset default and has not been
// changed yet. Any successful password change clears the flag (see the
// settings PATCH route); the flag itself is server-managed and stripped
// from client PATCH bodies, so it cannot be forged away.
export function isDefaultPasswordPending(settings) {
  return settings?.passwordMustChange === true;
}

// Reset to the known default (CLI "Reset Password to Default"): hash the
// default into settings.password, mark it must-change, and bump the token
// epoch so every pre-reset session dies. Old sessions are revoked even
// though the password hash changes (the fingerprint check would also
// catch it) — the bump is the belt-and-braces revocation.
export async function resetPasswordToDefault() {
  const settings = await getSettings();
  const hashed = await hashDashboardPassword(DEFAULT_DASHBOARD_PASSWORD);
  return updateSettings({
    password: hashed,
    passwordMustChange: true,
    tokenVersion: getTokenVersion(settings) + 1,
  });
}

// First-run password set (POST /api/init): store a user-chosen password
// as the initial password. The caller must have verified no password is
// stored yet — this helper re-checks and refuses to overwrite an existing
// one, so it can never be used to change a set password. The flag is
// cleared: a chosen password is not the default and needs no forced change.
export async function setFirstRunPassword(password) {
  const settings = await ensurePasswordReady();
  if (settings?.password) {
    throw new Error("Password already set");
  }
  const hashed = await hashDashboardPassword(password);
  return updateSettings({
    password: hashed,
    passwordMustChange: false,
    tokenVersion: getTokenVersion(settings) + 1,
  });
}

export function isBcryptHash(value) {
  return typeof value === "string" && BCRYPT_HASH_RE.test(value);
}

export async function hashDashboardPassword(password) {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(password, salt);
}

// bcrypt-only verification. Returns false for a missing, non-string, or
// non-bcrypt stored value: a legacy plaintext stored value can never
// authenticate until ensurePasswordReady() has re-hashed it (fail closed).
// There is no plaintext comparison anywhere in this path.
export async function verifyStoredPassword(password, storedHash) {
  if (typeof password !== "string" || !password) return false;
  if (!isBcryptHash(storedHash)) return false;
  try {
    return await bcrypt.compare(password, storedHash);
  } catch {
    return false;
  }
}

// Monotonic session epoch, persisted in settings. Bumped on every password
// change; tokens carry the epoch they were issued at and verify only when
// it still matches. Tokens issued before this change have no `tv` claim
// and are treated as epoch 0, so a deploy alone never logs anyone out.
export function getTokenVersion(settings) {
  return Number.isInteger(settings?.tokenVersion) && settings.tokenVersion >= 0
    ? settings.tokenVersion
    : 0;
}

// Fingerprint of the CURRENT stored password hash (sha256 of the hash, never
// of the password itself). Tokens carry it so that ANY password change —
// including paths that do not bump tokenVersion, e.g. the CLI reset that
// clears settings.password — invalidates tokens issued before the change.
// Legacy tokens without a `ph` claim fall back to the tokenVersion check.
function passwordFingerprint(settings) {
  return crypto
    .createHash("sha256")
    .update(String(settings?.password ?? ""))
    .digest("hex");
}

// First-boot / legacy migration. Called before any password verification:
// - stored bcrypt hash: no-op, login proceeds on the hash path — with one
//   recovery exception (issue #6): while the stored password is still the
//   reset default (passwordMustChange, local-only by design), a real
//   INITIAL_PASSWORD from the environment replaces it, so a remote or
//   container deployment that reset to the default can log in again by
//   setting INITIAL_PASSWORD and restarting. A user-chosen password (flag
//   clear) is never overridden by the env value.
// - stored legacy plaintext: re-hash the STORED VALUE itself and persist
//   it, so the same password keeps working via bcrypt afterwards. No
//   plaintext comparison happens anywhere in this path.
// - no stored password + INITIAL_PASSWORD set: hash the env value into
//   settings.password (first boot), so the env secret is never compared
//   in plaintext and never left unhashed.
// - no stored password + no env value: nothing to migrate; there is no
//   usable password and verification fails closed (no public default).
//   That state is recoverable only through the first-run path
//   (POST /api/init, sets the initial password when none is stored) or
//   the CLI reset (which stores the known default) — never by inventing
//   a password here.
let warnedInitialPasswordIgnored = false;

export async function ensurePasswordReady() {
  const settings = await getSettings();
  const stored = settings?.password;
  const rawInitial = process.env.INITIAL_PASSWORD;
  // A copied .env.example placeholder must never become a real password.
  const initial = rawInitial && !["change-me-to-a-strong-password","your-password","changeme","change-me","password"].includes(rawInitial.trim().toLowerCase()) ? rawInitial : undefined;
  const hasInitial = typeof initial === "string" && initial.length > 0;
  if (stored && isBcryptHash(stored)) {
    if (hasInitial && isDefaultPasswordPending(settings)) {
      if (initial !== DEFAULT_DASHBOARD_PASSWORD) {
        const hashed = await hashDashboardPassword(initial);
        return updateSettings({
          password: hashed,
          passwordMustChange: false,
          tokenVersion: getTokenVersion(settings) + 1,
        });
      }
    } else if (hasInitial && !warnedInitialPasswordIgnored) {
      // A stored user-chosen password wins over the env value. Say so once
      // per process: silently ignoring INITIAL_PASSWORD reads as "login is
      // broken" to container operators (issue #6).
      warnedInitialPasswordIgnored = true;
      console.warn(
        "[9router] INITIAL_PASSWORD is set, but a dashboard password is already stored and takes precedence. " +
          "If login with INITIAL_PASSWORD fails, the stored password differs — change it in the dashboard, " +
          "or reset it via the 9Router CLI and restart with INITIAL_PASSWORD set."
      );
    }
    return settings;
  }
  if (typeof stored === "string" && stored.length > 0) {
    const hashed = await hashDashboardPassword(stored);
    return updateSettings({ password: hashed });
  }
  if (hasInitial) {
    const hashed = await hashDashboardPassword(initial);
    return updateSettings({ password: hashed });
  }
  return settings;
}

const PLACEHOLDER_JWT_SECRETS = new Set([
  "change-me-to-a-long-random-secret",
  "your-jwt-secret",
  "jwt-secret",
  "secret",
  "changeme",
  "change-me",
]);

function loadJwtSecret() {
  const envSecret = process.env.JWT_SECRET?.trim();
  // A copied .env.example placeholder is public knowledge — never sign with
  // it; fall through to the generated per-install secret instead.
  if (envSecret && !PLACEHOLDER_JWT_SECRETS.has(envSecret.toLowerCase())) return envSecret;
  const file = path.join(DATA_DIR, "jwt-secret");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {}
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(file, generated, { mode: 0o600 });
  return generated;
}

const SECRET = new TextEncoder().encode(loadJwtSecret());

// Secure follows the transport (audit item 6e, pro.29; issue #6): flagged
// on HTTPS requests, off on plain HTTP so browsers accept the cookie at
// all. AUTH_COOKIE_SECURE=true/false forces it either way.
export function shouldUseSecureCookie(request) {
  return shouldSetSecureCookie(request);
}

export async function createDashboardAuthToken(claims = {}) {
  const settings = await getSettings().catch(() => null);
  return new SignJWT({
    authenticated: true,
    ...claims,
    tv: getTokenVersion(settings),
    ph: passwordFingerprint(settings),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(SECRET);
}

// Shared revocation check for verify + session read: the token's epoch must
// still be current, and — when the token carries a password fingerprint —
// the fingerprint must still match the stored password hash. Any failure
// (bad signature, expired, revoked, settings unreadable) fails closed.
async function isTokenPayloadCurrent(payload) {
  const settings = await getSettings();
  if (getTokenVersion(settings) !== (Number.isInteger(payload?.tv) && payload.tv >= 0 ? payload.tv : 0)) {
    return false;
  }
  if (typeof payload?.ph === "string" && payload.ph !== passwordFingerprint(settings)) {
    return false;
  }
  return true;
}

export async function verifyDashboardAuthToken(token) {
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, SECRET);
    return await isTokenPayloadCurrent(payload);
  } catch {
    return false;
  }
}

export async function getDashboardAuthSession(token) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, SECRET);
    if (!(await isTokenPayloadCurrent(payload))) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function setDashboardAuthCookie(cookieStore, request, claims = {}) {
  const token = await createDashboardAuthToken(claims);
  cookieStore.set("auth_token", token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  });
}

export function clearDashboardAuthCookie(cookieStore) {
  cookieStore.delete("auth_token");
}

// Verify the current dashboard password (re-auth for sensitive actions).
// bcrypt-only, after first-boot/legacy migration — see ensurePasswordReady.
export async function verifyDashboardPassword(password) {
  if (typeof password !== "string" || !password) return false;
  const settings = await ensurePasswordReady();
  return verifyStoredPassword(password, settings?.password);
}
