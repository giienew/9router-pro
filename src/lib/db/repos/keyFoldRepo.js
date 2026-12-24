// Fold opt-in per API key (9Router Pro) — default off; only keys the
// owner explicitly enables get huge tool results folded into a digest.
//   scope "keyFold": key = api key id, value = { enabled: true }
import { makeKv } from "../helpers/kvStore.js";
const kv = makeKv("keyFold");
export async function getKeyFold(keyId) {
  if (!keyId) return false;
  const v = await kv.get(keyId).catch(() => null);
  return v?.enabled === true;
}
export async function getAllKeyFolds() {
  const all = (await kv.getAll?.().catch(() => ({}))) || {};
  const out = {};
  for (const [id, v] of Object.entries(all)) if (v?.enabled === true) out[id] = true;
  return out;
}
export async function setKeyFold(keyId, enabled) {
  if (enabled) await kv.set(keyId, { enabled: true });
  else await kv.remove(keyId);
  return !!enabled;
}
export async function deleteKeyFold(keyId) { await kv.remove(keyId); }
