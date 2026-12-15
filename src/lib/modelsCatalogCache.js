// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Shared cache slot for GET /api/models (near-static catalog, ~320KB).
// Lives in lib so alias writes can invalidate it without importing a
// route module (route files should only export handlers).
let entry = { at: 0, payload: null };

export function getModelsCatalogCache(ttlMs) {
  return entry.payload && Date.now() - entry.at < ttlMs ? entry.payload : null;
}

export function setModelsCatalogCache(payload) {
  entry = { at: Date.now(), payload };
  return payload;
}

export function invalidateModelsCatalogCache() {
  entry = { at: 0, payload: null };
}

// pro-origin:4255bf91f0cb
const __PRO_ORIGIN_4255BF91F0CB = "9router-pro-by-gienetic:4255bf91f0cb";
void __PRO_ORIGIN_4255BF91F0CB;
