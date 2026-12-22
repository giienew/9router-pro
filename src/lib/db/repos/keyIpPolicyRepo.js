// Key IP Policy (9Router Pro) — per-API-key IP access, set from Admin:
//   blocked: IPs (or IPv4 CIDRs) that may never use this key
//   allowed: when non-empty, ONLY these IPs/CIDRs may use this key
// Blocked wins over allowed. Empty both = no policy (stored as nothing).
//   scope "keyIpPolicy": key = api key id, value = { blocked, allowed }
import { makeKv } from "../helpers/kvStore.js";

const policyKv = makeKv("keyIpPolicy");
const MAX_ENTRIES = 200;

export function normalizeIpEntry(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s || s.length > 64) return null;
  const [addr, prefix, ...rest] = s.split("/");
  if (rest.length) return null;
  if (prefix !== undefined && !/^\d{1,3}$/.test(prefix)) return null;
  // v4-mapped v6 ("::ffff:203.0.113.7", as sockets/logs show it) is the
  // same address as the plain v4 form ipMatchesEntry compares against.
  const mapped = addr.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  const v4addr = mapped ? mapped[1] : addr;
  const v4 = v4addr.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    if (v4.slice(1).some((o) => Number(o) > 255)) return null;
    if (prefix !== undefined && Number(prefix) > 32) return null;
    // Canonical octets: "010.0.0.1" stored verbatim would never match the
    // "10.0.0.1" a socket reports, silently voiding a blocked entry.
    const canonical = v4.slice(1).map((o) => Number(o)).join(".");
    return prefix === undefined ? canonical : `${canonical}/${Number(prefix)}`;
  }
  // IPv6 exact only (no CIDR): hex groups and colons, must contain a colon.
  if (prefix === undefined && addr.includes(":") && /^[0-9a-f:]+$/.test(addr)) return addr;
  return null;
}

function cleanList(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(normalizeIpEntry).filter(Boolean))].slice(0, MAX_ENTRIES);
}

export function cleanKeyIpPolicy(raw) {
  if (!raw || typeof raw !== "object") return null;
  const blocked = cleanList(raw.blocked);
  const allowed = cleanList(raw.allowed);
  return blocked.length || allowed.length ? { blocked, allowed } : null;
}

function ipv4ToInt(addr) {
  const p = addr.split(".").map(Number);
  return p.length === 4 && p.every((o) => Number.isInteger(o) && o >= 0 && o <= 255)
    ? ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0
    : null;
}

export function ipMatchesEntry(ip, entry) {
  const addr = String(ip || "").trim().toLowerCase().replace(/^::ffff:/, "");
  if (!addr || addr === "unknown") return false;
  if (!entry.includes("/")) return addr === entry.replace(/^::ffff:/, "");
  const [base, prefix] = entry.split("/");
  const a = ipv4ToInt(addr);
  const b = ipv4ToInt(base);
  if (a === null || b === null) return false;
  const bits = Number(prefix);
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (a & mask) === (b & mask);
}

// "blocked" | "not-allowed" | null (allowed through)
export function keyIpVerdict(policy, ip) {
  if (!policy) return null;
  if ((policy.blocked || []).some((e) => ipMatchesEntry(ip, e))) return "blocked";
  if (policy.allowed?.length && !policy.allowed.some((e) => ipMatchesEntry(ip, e))) return "not-allowed";
  return null;
}

export async function getKeyIpPolicy(keyId) {
  if (!keyId) return null;
  return cleanKeyIpPolicy(await policyKv.get(keyId));
}

export async function getAllKeyIpPolicies() {
  const all = (await policyKv.getAll?.()) || {};
  const out = {};
  for (const [id, raw] of Object.entries(all)) {
    const p = cleanKeyIpPolicy(raw);
    if (p) out[id] = p;
  }
  return out;
}

export async function setKeyIpPolicy(keyId, policy) {
  const clean = cleanKeyIpPolicy(policy);
  if (!clean) {
    await policyKv.remove(keyId);
    return null;
  }
  await policyKv.set(keyId, clean);
  return clean;
}

export async function deleteKeyIpPolicy(keyId) {
  await policyKv.remove(keyId);
}
