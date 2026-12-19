import { machineIdSync } from 'node-machine-id';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '@/lib/dataDir';

const MACHINE_ID_FILE = path.join(DATA_DIR, 'machine-id');
const AUTH_DIR = path.join(DATA_DIR, 'auth');
const CLI_SECRET_FILE = path.join(AUTH_DIR, 'cli-secret');
const CLI_AUTH_SALT = '9r-cli-auth';
let cachedRawId = null;
let cachedCliSecret = null;
let cachedSalt = null;

// Persist raw machine ID to file → guarantees CLI/server/middleware see same value
// even when machineIdSync fails or returns inconsistent values across runtimes.
function loadRawMachineId() {
  if (cachedRawId) return cachedRawId;
  try {
    cachedRawId = fs.readFileSync(MACHINE_ID_FILE, 'utf8').trim();
    if (cachedRawId) return cachedRawId;
  } catch {}
  try {
    cachedRawId = machineIdSync();
  } catch {
    cachedRawId = crypto.randomUUID();
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(MACHINE_ID_FILE, cachedRawId, { mode: 0o600 });
  } catch {}
  return cachedRawId;
}

// Random secret persisted on first run → unpredictable CLI token even when machineId leaks.
function loadCliSecret() {
  if (cachedCliSecret) return cachedCliSecret;
  try {
    cachedCliSecret = fs.readFileSync(CLI_SECRET_FILE, 'utf8').trim();
    if (cachedCliSecret) return cachedCliSecret;
  } catch {}
  cachedCliSecret = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    fs.writeFileSync(CLI_SECRET_FILE, cachedCliSecret, { mode: 0o600 });
  } catch {}
  return cachedCliSecret;
}

// Default salt: env MACHINE_ID_SALT, else a generated file in DATA_DIR
// (machine-id-salt, mode 0600). No source-tree constant. Rotating the salt
// changes the machineId segment of NEW keys only; existing keys still
// authenticate via the DB hash lookup and keep their stored machineId.
function loadMachineIdSalt() {
  if (cachedSalt) return cachedSalt;
  const env = (process.env.MACHINE_ID_SALT || '').trim();
  if (env) return (cachedSalt = env);
  const file = path.join(DATA_DIR, 'machine-id-salt');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing) return (cachedSalt = existing);
  } catch {}
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, generated, { mode: 0o600, flag: 'wx' });
    return (cachedSalt = generated);
  } catch {
    try {
      const existing = fs.readFileSync(file, 'utf8').trim();
      if (existing) return (cachedSalt = existing);
    } catch {}
  }
  console.warn('[machineId] DATA_DIR unwritable; using legacy salt. Set MACHINE_ID_SALT.');
  return (cachedSalt = 'endpoint-proxy-salt');
}

export async function getConsistentMachineId(salt = null) {
  const saltValue = salt || loadMachineIdSalt();
  const raw = loadRawMachineId();
  const extra = saltValue === CLI_AUTH_SALT ? loadCliSecret() : '';
  return crypto.createHash('sha256').update(raw + saltValue + extra).digest('hex').substring(0, 16);
}

export async function getRawMachineId() {
  return loadRawMachineId();
}

/**
 * Check if we're running in browser or server environment
 * @returns {boolean} True if in browser, false if in server
 */
export function isBrowser() {
  return typeof window !== 'undefined';
}
