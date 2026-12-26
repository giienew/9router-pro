// Read a human-readable error message from an API payload whose error may
// be a plain string (legacy routes) or { code, message } (canonical M-3
// shape). Used by dashboard clients so a shape change never renders
// "[object Object]".
export function errorText(data, fallback = "An error occurred") {
  const err = data?.error;
  if (typeof err === "string" && err) return err;
  if (err && typeof err === "object" && typeof err.message === "string" && err.message) {
    return err.message;
  }
  return fallback;
}

// A fetch() that never reached the server (server stopped, connection
// dropped) rejects with a bare TypeError "Failed to fetch" — showing that
// raw reads like an app bug. Name the real cause and the check instead.
export function fetchErrorText(error, fallback = "An error occurred") {
  const msg = String(error?.message || "");
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return "Server tidak terjangkau — pastikan 9Router masih berjalan, lalu coba lagi.";
  }
  return msg || fallback;
}
