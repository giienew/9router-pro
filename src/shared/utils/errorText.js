// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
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

// pro-origin:65340601345b
const __PRO_ORIGIN_65340601345B = "9router-pro-by-gienetic:65340601345b";
void __PRO_ORIGIN_65340601345B;
