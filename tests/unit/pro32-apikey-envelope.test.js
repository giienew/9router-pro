// pro.32 audit — key-reveal envelope support in apiKeysRepo + the
// models/index re-exports (tasks 3 + 4).
// Run from tests/:
//   bun x vitest run unit/pro32-apikey-envelope.test.js
// Proof strategy: a REAL temp SQLite DB (DATA_DIR), exactly like
// unit/router-api-keys-hashed.test.js. The credential key is a random
// per-run 64-hex fixture — never a real secret.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
const originalCredKey = process.env.PRO_CREDENTIAL_KEY;
const TEST_CRED_KEY = randomBytes(32).toString("hex");
const WRONG_CRED_KEY = randomBytes(32).toString("hex");
const MACHINE_ID = "0123456789abcdef";

let tempDir;
let driver;
let keysRepo;

async function storedRow(id) {
  const adapter = await driver.getAdapter();
  return adapter.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-keys-envelope-"));
  process.env.DATA_DIR = tempDir;
  process.env.PRO_CREDENTIAL_KEY = TEST_CRED_KEY;
  vi.resetModules();
  driver = await import("../../src/lib/db/driver.js");
  await driver.getAdapter();
  keysRepo = await import("../../src/lib/db/repos/apiKeysRepo.js");
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  if (originalCredKey === undefined) delete process.env.PRO_CREDENTIAL_KEY;
  else process.env.PRO_CREDENTIAL_KEY = originalCredKey;
});

describe("keyEnc envelope (create / reveal / rotate)", () => {
  let createdId;
  let createdRaw;

  it("stores an AES envelope at creation and round-trips it (credential key configured)", async () => {
    const created = await keysRepo.createApiKey("env-key", MACHINE_ID);
    createdId = created.id;
    createdRaw = created.key;

    const enc = await keysRepo.getApiKeyEncById(created.id);
    expect(typeof enc).toBe("string");
    expect(enc).not.toContain(createdRaw);
    expect(JSON.parse(enc)).toMatchObject({ v: 1 });
    expect(keysRepo.decryptStoredApiKey(enc)).toBe(createdRaw);
    expect((await keysRepo.getApiKeyById(created.id)).hasReveal).toBe(true);

    // The stored `key` column is the hash, never the raw value.
    const row = await storedRow(created.id);
    expect(row.key.startsWith("sha256:")).toBe(true);
    expect(row.key).not.toContain(createdRaw);
  });

  it("seals an envelope via the DATA_DIR credential-key fallback when env is unset (fresh install reveal works)", async () => {
    delete process.env.PRO_CREDENTIAL_KEY;
    try {
      const created = await keysRepo.createApiKey("no-env-key", MACHINE_ID);
      const enc = await keysRepo.getApiKeyEncById(created.id);
      expect(enc).not.toBeNull();
      expect((await keysRepo.getApiKeyById(created.id)).hasReveal).toBe(true);
      expect(keysRepo.decryptStoredApiKey(enc)).toBe(created.key);
    } finally {
      process.env.PRO_CREDENTIAL_KEY = TEST_CRED_KEY;
    }
  });

  it("distinguishes decrypt failure from a missing envelope: wrong credential key keeps the envelope but decrypts to null", async () => {
    const enc = await keysRepo.getApiKeyEncById(createdId);
    expect(enc).not.toBeNull();
    expect(keysRepo.decryptStoredApiKey(enc)).toBe(createdRaw);

    process.env.PRO_CREDENTIAL_KEY = WRONG_CRED_KEY;
    try {
      // Envelope still present (so the reveal route must NOT 410)...
      expect(await keysRepo.getApiKeyEncById(createdId)).toBe(enc);
      // ...but undecryptable (so the reveal route must NOT 200 either).
      expect(keysRepo.decryptStoredApiKey(enc)).toBeNull();
    } finally {
      process.env.PRO_CREDENTIAL_KEY = TEST_CRED_KEY;
    }
    expect(keysRepo.decryptStoredApiKey(enc)).toBe(createdRaw);
  });

  it("rotates the envelope on regenerate and keeps it on a round-tripped-hash update", async () => {
    const updated = await keysRepo.updateApiKey(createdId, { key: "new-raw-key-xyz-123" });
    expect(updated).not.toBeNull();
    expect(keysRepo.decryptStoredApiKey(await keysRepo.getApiKeyEncById(createdId)))
      .toBe("new-raw-key-xyz-123");
    expect(await keysRepo.validateApiKey("new-raw-key-xyz-123")).toBe(true);

    // Round-trip: read the record (key is now the stored hash) and update
    // only the name — the envelope must survive untouched.
    const record = await keysRepo.getApiKeyById(createdId);
    expect(record.key.startsWith("sha256:")).toBe(true);
    await keysRepo.updateApiKey(createdId, { name: "renamed" });
    expect(keysRepo.decryptStoredApiKey(await keysRepo.getApiKeyEncById(createdId)))
      .toBe("new-raw-key-xyz-123");
  });

  it("captures the envelope when a legacy plaintext key is validated (lazy migration)", async () => {
    const plaintext = "legacy-plaintext-key-987654";
    const adapter = await driver.getAdapter();
    adapter.run(
      `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, expiresAt, accessRestricted, accessAllow) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["legacy-1", plaintext, "legacy", "m-legacy", 1, new Date().toISOString(), null, 0, null]
    );

    expect(await keysRepo.validateApiKey(plaintext)).toBe(true);

    const row = await storedRow("legacy-1");
    expect(row.key.startsWith("sha256:")).toBe(true);
    expect(keysRepo.decryptStoredApiKey(row.keyEnc)).toBe(plaintext);
  });

  it("decryptStoredApiKey returns null for missing/garbage input and never echoes the envelope", () => {
    expect(keysRepo.decryptStoredApiKey(null)).toBeNull();
    expect(keysRepo.decryptStoredApiKey("")).toBeNull();
    expect(keysRepo.decryptStoredApiKey("not-an-envelope")).toBeNull();
    const enc = JSON.stringify({ v: 1, iv: "aQ==", tag: "bQ==", data: "Yw==" });
    expect(keysRepo.decryptStoredApiKey(enc)).toBeNull();
  });
});

describe("src/models/index.js re-exports the apiKey surface", () => {
  // Importing @/models pulls the whole localDb chain (dozens of repos);
  // module transform alone can exceed the default 5s test timeout here.
  it("exposes getApiKeyById / getApiKeyByKey / updateApiKey / isKeyExpired and the envelope helpers", async () => {
    const models = await import("@/models/index.js");
    for (const name of [
      "getApiKeys",
      "getApiKeyById",
      "getApiKeyByKey",
      "createApiKey",
      "updateApiKey",
      "deleteApiKey",
      "validateApiKey",
      "isKeyExpired",
      "getApiKeyEncById",
      "decryptStoredApiKey",
    ]) {
      expect(typeof models[name], `models.${name}`).toBe("function");
    }
    // The envelope helpers are the repo's own functions, not copies.
    expect(models.getApiKeyEncById).toBe(keysRepo.getApiKeyEncById);
    expect(models.decryptStoredApiKey).toBe(keysRepo.decryptStoredApiKey);
    expect(models.getApiKeyById).toBe(keysRepo.getApiKeyById);
    expect(models.isKeyExpired).toBe(keysRepo.isKeyExpired);
  }, 30000);
});
