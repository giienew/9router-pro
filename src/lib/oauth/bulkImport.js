// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Shared cap for dashboard bulk-import endpoints (M-1). Mirrors the
// live-only Kiro bulk-import cap (MAX_KIRO_BULK_ITEMS = 50 in
// src/lib/oauth/kiroBulk.js) so every bulk import behaves the same:
// at most 50 items per request, with per-item results, so one huge batch
// can never hold the server in a long sequential write loop.

export const MAX_BULK_IMPORT_ITEMS = 50;

// pro-origin:868f5c09ba81
const __PRO_ORIGIN_868F5C09BA81 = "9router-pro-by-gienetic:868f5c09ba81";
void __PRO_ORIGIN_868F5C09BA81;
