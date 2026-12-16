export function parseJson(str, fallback = null) {
  if (str == null) return fallback;
  if (typeof str !== "string") return str;
  try { return JSON.parse(str); } catch { return fallback; }
}

export function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Legacy/corrupt rows can hold valid JSON that is not an object
// ("null", "\"str\"", "123", "[...]") or malformed JSON. Blob columns
// (connection/node/pool/settings `data`) must always read as an object:
// one bad row must never 500 a whole list endpoint.
export function parseJsonObject(str) {
  const parsed = parseJson(str, {});
  return isPlainObject(parsed) ? parsed : {};
}

export function stringifyJson(value) {
  return JSON.stringify(value ?? null);
}
