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
