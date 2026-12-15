import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { keyAccessFromColumns, keyAccessToColumns } from "@/shared/utils/keyAccess.js";
import { hashApiKey, isHashedApiKey, verifyApiKeyHash } from "@/shared/utils/apiKey.js";
import { encryptValue, decryptValue, isKeyConfigured } from "@/lib/atRestCrypto.js";
import { KEY_ACCESS_UNRESTRICTED } from "@/shared/constants/keyAccess.js";
import { invalidateModelsListCache } from "@/sse/services/modelsListCache.js";
import { isInternalApiToken } from "@/lib/auth/internalToken.js";
import { limitPeriodBounds } from "@/shared/utils/keyLimits.js";

// keyEnc column (reveal envelopes) is declared in src/lib/db/schema.js in
// the live tree, but pro.31's schema does not have it yet — and schema.js
// is outside this file's scope. Until that one-line addition lands, make
// sure the column exists here, lazily, before any statement touches it:
// without this, an INSERT/UPDATE/SELECT naming keyEnc would throw
// ("no such column") on a pro.31 database. PRAGMA + ADD COLUMN, both
// best-effort; false means "no envelope support on this DB" and callers
// fall back to the pre-envelope behaviour (keyEnc stays NULL, keys stay
// uncopyable until regenerate). Once schema.js declares the column, this
// is a no-op PRAGMA check.
function ensureKeyEncColumn(db) {
  try {
    if (!db || typeof db.all !== "function") return false;
    const cols = db.all(`PRAGMA table_info(apiKeys)`) || [];
    if (cols.some((c) => c?.name === "keyEnc")) return true;
    const exec = typeof db.exec === "function" ? db.exec.bind(db) : db.run.bind(db);
    exec(`ALTER TABLE apiKeys ADD COLUMN keyEnc TEXT`);
    return true;
  } catch {
    return false;
  }
}

// Audit item 3 — lazy migration: the live DB stores router keys in
// PLAINTEXT today. On the first successful validation of a still-plaintext
// row, replace the stored value with its hash IN PLACE (same id, same
// name, same access/expiry). The UPDATE is guarded by `AND key = ?` so a
// concurrent migration cannot clobber it, and any failure is swallowed:
// migration must never fail a validation that already succeeded.
function migrateStoredKeyToHash(db, row) {
  try {
    const hashed = hashApiKey(row.key);
    // Re-audit 2026-11-21: the raw value is in hand RIGHT NOW — store its
    // envelope too, or the key can never be copied again after this hash.
    // (4 live keys were still plaintext because they'd never been validated
    // since the migration landed; their raw values would have been lost.)
    // Only when the credential key is configured and no envelope exists yet.
    const enc = !row.keyEnc && isKeyConfigured() ? encryptValue(row.key) : null;
    const res = enc && ensureKeyEncColumn(db)
      ? db.run(`UPDATE apiKeys SET key = ?, keyEnc = ? WHERE id = ? AND key = ?`, [hashed, enc, row.id, row.key])
      : db.run(`UPDATE apiKeys SET key = ? WHERE id = ? AND key = ?`, [hashed, row.id, row.key]);
    if ((res?.changes ?? 0) > 0) return { ...row, key: hashed, keyEnc: enc || row.keyEnc || null };
  } catch {}
  return null;
}

function limitFromColumns(row) {
  if (!row.limitType || !(row.limitValue > 0)) return null;
  return { type: row.limitType, value: row.limitValue, reset: row.limitReset || "never" };
}

function limitToColumns(limit) {
  return limit ? [limit.type, limit.value, limit.reset] : [null, null, null];
}

function rowToKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    note: row.note || null,
    machineId: row.machineId,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt || null,
    access: keyAccessFromColumns(row.accessRestricted, row.accessAllow),
    // Reveal: boolean only — the envelope itself never leaves the repo.
    hasReveal: !!row.keyEnc,
    limit: limitFromColumns(row),
  };
}

// Per-key policy (P3-26): a key is expired only when expiresAt parses to a
// date in the past. Garbage values fail open (treated as no expiry) so a
// corrupt row cannot lock out an otherwise valid key; the dashboard PUT
// route validates the format on write.
export function isKeyExpired(expiresAt, now = Date.now()) {
  if (!expiresAt) return false;
  const t = new Date(expiresAt).getTime();
  if (!Number.isFinite(t)) return false;
  return t <= now;
}

export async function getApiKeys() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM apiKeys ORDER BY createdAt ASC`);
  return rows.map(rowToKey);
}

export async function getApiKeyById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
  return rowToKey(row);
}

// Reveal (Appsheet complaint 2026-11-21): read the encrypted copy of a
// key's raw value. Returns null when the key predates the keyEnc column
// (unrecoverable) or no credential key is configured. Only the
// dashboard-gated POST /api/keys/[id]/reveal may call this — never a
// list/read route, never an API-key-authenticated caller.
export async function getApiKeyEncById(id) {
  const db = await getAdapter();
  if (!ensureKeyEncColumn(db)) return null;
  const row = db.get(`SELECT keyEnc FROM apiKeys WHERE id = ?`, [id]);
  return row?.keyEnc || null;
}

// Decrypt a stored envelope back to the raw key. Returns null when there
// is no envelope OR decryption fails (wrong/absent credential key) — the
// two cases are intentionally NOT distinguished here: the caller (reveal
// route) checks getApiKeyEncById first, so a null here with a present
// envelope means "decrypt failed", never "key predates the feature".
// Never throws, never returns the envelope itself.
export function decryptStoredApiKey(keyEnc) {
  if (!keyEnc || typeof keyEnc !== "string") return null;
  const out = decryptValue(keyEnc);
  if (!out || out === keyEnc) return null;
  return out;
}

// Used by the /v1 handlers to read the presented key's access settings.
// Audit item 3: matches BOTH stored formats. (1) Hashed rows: indexed
// lookup by hashApiKey(presented), then a constant-time digest check.
// (2) Legacy plaintext rows: lookup by the presented value, constant-time
// digest check, then hash-in-place migration. A stored HASH presented as a
// bearer token never matches: hash(storedHash) != storedHash, and branch
// (2) rejects hashed rows outright.
export async function getApiKeyByKey(key) {
  if (!key) return null;
  const db = await getAdapter();
  let row = db.get(`SELECT * FROM apiKeys WHERE key = ?`, [hashApiKey(key)]);
  if (row && verifyApiKeyHash(key, row.key)) return rowToKey(row);
  row = db.get(`SELECT * FROM apiKeys WHERE key = ?`, [key]);
  if (!row) return null;
  if (isHashedApiKey(row.key)) return null;
  if (!verifyApiKeyHash(key, row.key)) return null;
  return rowToKey(migrateStoredKeyToHash(db, row) || row);
}

export async function createApiKey(name, machineId, opts = {}) {
  if (!machineId) throw new Error("machineId is required");
  const db = await getAdapter();
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  // opt10: a custom value is stored verbatim (generation skipped); a
  // generated value retries on (extremely unlikely) collision.
  let key;
  if (typeof opts.customKey === "string" && opts.customKey.trim() !== "") {
    key = opts.customKey.trim();
  } else {
    let generated = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateApiKeyWithMachine(machineId, opts.prefix);
      if (!(await getApiKeyByKey(candidate.key))) { generated = candidate; break; }
    }
    if (!generated) throw new Error("Failed to generate a unique key");
    key = generated.key;
  }
  const expiresAt = opts.expiresAt || null;
  // Audit item 3: only the HASH is stored. The returned object's `key` is
  // the plaintext value, held in memory ONLY so the POST 201 creation
  // response can disclose it once; it is never written to the DB and no
  // read path ever returns it again. getApiKeys/getApiKeyById return the
  // stored (hashed) value in `key` — callers must not treat it as a secret.
  const storedKey = hashApiKey(key);
  const apiKey = {
    id: uuidv4(),
    name,
    note: typeof opts.note === "string" && opts.note.trim() ? opts.note.trim() : null,
    key,
    machineId,
    isActive: true,
    createdAt: new Date().toISOString(),
    expiresAt,
    access: { restricted: false, allow: [] },
    limit: opts.limit || null,
  };
  const cols = keyAccessToColumns(KEY_ACCESS_UNRESTRICTED);
  // Reveal (Appsheet complaint 2026-11-21): store an encrypted copy of
  // the raw key so it can be copied again later. Only when the credential
  // key is configured — encryptValue without it returns plaintext, which
  // must never be stored. NULL means "not copyable" (reveal 410s).
  const hasKeyEnc = ensureKeyEncColumn(db);
  const keyEnc = hasKeyEnc && isKeyConfigured() ? encryptValue(key) : null;
  if (hasKeyEnc) {
    db.run(
      `INSERT INTO apiKeys(id, key, name, note, machineId, isActive, createdAt, expiresAt, accessRestricted, accessAllow, keyEnc, limitType, limitValue, limitReset) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [apiKey.id, storedKey, apiKey.name, apiKey.note, apiKey.machineId, 1, apiKey.createdAt, expiresAt, cols.accessRestricted, cols.accessAllow, keyEnc, ...limitToColumns(apiKey.limit)]
    );
  } else {
    db.run(
      `INSERT INTO apiKeys(id, key, name, note, machineId, isActive, createdAt, expiresAt, accessRestricted, accessAllow, limitType, limitValue, limitReset) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [apiKey.id, storedKey, apiKey.name, apiKey.note, apiKey.machineId, 1, apiKey.createdAt, expiresAt, cols.accessRestricted, cols.accessAllow, ...limitToColumns(apiKey.limit)]
    );
  }
  invalidateModelsListCache();
  return apiKey;
}

export async function updateApiKey(id, data) {
  const db = await getAdapter();
  // Ensure the envelope column exists BEFORE the SELECT below, so a row
  // read inside the transaction already carries its keyEnc (otherwise a
  // plain name/active update would silently clear a live envelope).
  const hasKeyEnc = ensureKeyEncColumn(db);
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToKey(row), ...data };
    // Audit item 3: a new plaintext value (regenerate / custom) is hashed
    // before it is written. A value that is already a stored hash (e.g. a
    // record round-tripped through a read) is stored as-is, never double-
    // hashed — hashApiKey(hash) would be unverifiable.
    const storedKey =
      typeof merged.key === "string" && merged.key && !isHashedApiKey(merged.key)
        ? hashApiKey(merged.key)
        : merged.key;
    // Reveal: a new plaintext value also rotates the encrypted copy so
    // the new key stays copyable; without a credential key it clears to
    // NULL (never plaintext). A round-tripped hash keeps the old envelope.
    const isNewPlaintext = typeof merged.key === "string" && merged.key && !isHashedApiKey(merged.key);
    const nextKeyEnc = isNewPlaintext
      ? (hasKeyEnc && isKeyConfigured() ? encryptValue(merged.key) : null)
      : (row.keyEnc || null);
    const cols = keyAccessToColumns(merged.access);
    if (hasKeyEnc) {
      db.run(
        `UPDATE apiKeys SET key = ?, name = ?, note = ?, machineId = ?, isActive = ?, expiresAt = ?, accessRestricted = ?, accessAllow = ?, keyEnc = ?, limitType = ?, limitValue = ?, limitReset = ? WHERE id = ?`,
        [storedKey, merged.name, merged.note || null, merged.machineId, merged.isActive ? 1 : 0, merged.expiresAt || null, cols.accessRestricted, cols.accessAllow, nextKeyEnc, ...limitToColumns(merged.limit), id]
      );
    } else {
      db.run(
        `UPDATE apiKeys SET key = ?, name = ?, note = ?, machineId = ?, isActive = ?, expiresAt = ?, accessRestricted = ?, accessAllow = ?, limitType = ?, limitValue = ?, limitReset = ? WHERE id = ?`,
        [storedKey, merged.name, merged.note || null, merged.machineId, merged.isActive ? 1 : 0, merged.expiresAt || null, cols.accessRestricted, cols.accessAllow, ...limitToColumns(merged.limit), id]
      );
    }
    result = rowToKey(db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]));
  });
  if (result) invalidateModelsListCache();
  return result;
}

export async function deleteApiKey(id) {
  const db = await getAdapter();
  const res = db.run(`DELETE FROM apiKeys WHERE id = ?`, [id]);
  const ok = (res?.changes ?? 0) > 0;
  if (ok) invalidateModelsListCache();
  return ok;
}

export async function validateApiKey(key) {
  if (!key) return false;
  // (0) Internal service token (server-side consumers only): valid and
  // unrestricted, never expires. Checked first so internal callers never
  // depend on a user key's plaintext.
  if (await isInternalApiToken(key).catch(() => false)) return true;
  const db = await getAdapter();
  // (1) Hashed rows: indexed hash lookup + constant-time digest check.
  let row = db.get(`SELECT isActive, expiresAt, key FROM apiKeys WHERE key = ?`, [hashApiKey(key)]);
  if (row && verifyApiKeyHash(key, row.key)) {
    if (!(row.isActive === 1 || row.isActive === true)) return false;
    return !isKeyExpired(row.expiresAt);
  }
  // (2) Legacy plaintext rows: validate, then hash in place (lazy
  // migration — the Hermes/ONWER key keeps working on its very first
  // request after deploy, and every request after). A stored hash
  // presented as a bearer token is rejected here, never validated.
  row = db.get(`SELECT id, isActive, expiresAt, key FROM apiKeys WHERE key = ?`, [key]);
  if (!row) return false;
  if (isHashedApiKey(row.key)) return false;
  if (!verifyApiKeyHash(key, row.key)) return false;
  migrateStoredKeyToHash(db, row);
  if (!(row.isActive === 1 || row.isActive === true)) return false;
  return !isKeyExpired(row.expiresAt);
}

/** Spend of `key` in its limit's current reset period: { cost, tokens }. */
export async function getApiKeyPeriodUsage(key, reset, now = new Date()) {
  const db = await getAdapter();
  const { start } = limitPeriodBounds(reset, now);
  if (!isHashedApiKey(key)) {
    const row = db.get(
      `SELECT COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(promptTokens + completionTokens), 0) AS tokens
       FROM usageHistory WHERE apiKey = ?${start ? " AND timestamp >= ?" : ""}`,
      start ? [key, start.toISOString()] : [key]
    );
    return { cost: row?.cost || 0, tokens: row?.tokens || 0 };
  }
  // Pro: apiKeys.key is hashed at rest, usageHistory.apiKey holds the
  // presented plaintext — exact match would always read 0 and the ori
  // limit gate would never block. Group the period by presented key and
  // match by hash (same rule as getKeysUsageBatch).
  const rows = db.all(
    `SELECT apiKey, COALESCE(SUM(cost), 0) AS cost,
            COALESCE(SUM(promptTokens + completionTokens), 0) AS tokens
     FROM usageHistory${start ? " WHERE timestamp >= ?" : ""} GROUP BY apiKey`,
    start ? [start.toISOString()] : []
  );
  for (const row of rows) {
    if (row.apiKey === key || (row.apiKey && hashApiKey(row.apiKey) === key)) {
      return { cost: row.cost || 0, tokens: row.tokens || 0 };
    }
  }
  return { cost: 0, tokens: 0 };
}
