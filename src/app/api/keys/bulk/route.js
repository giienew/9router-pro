// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getApiKeyById, deleteApiKey } from "@/lib/localDb";
import { MAX_BULK_IMPORT_ITEMS } from "@/lib/oauth/bulkImport";

export const dynamic = "force-dynamic";

// DELETE /api/keys/bulk — bulk delete API keys. (Bulk EDIT already exists
// as PATCH /api/keys; this completes the parity: edit + delete in bulk.)
// Body: { ids: [...] }. Per-key results: successes in `deleted`, failures
// in `failed` — one bad id never aborts the rest. Capped at 50/request,
// like the bulk imports and the bulk key editor.
export async function DELETE(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === "string") : [];
    if (!ids.length) {
      return NextResponse.json({ error: "ids[] is required" }, { status: 400 });
    }
    if (ids.length > MAX_BULK_IMPORT_ITEMS) {
      return NextResponse.json(
        { error: `Bulk delete is limited to ${MAX_BULK_IMPORT_ITEMS} keys per request` },
        { status: 400 }
      );
    }
    const deleted = [];
    const failed = [];
    for (const id of ids) {
      try {
        const existing = await getApiKeyById(id);
        if (!existing) { failed.push({ id, error: "Key not found" }); continue; }
        const ok = await deleteApiKey(id);
        if (ok) deleted.push(id);
        else failed.push({ id, error: "Delete failed" });
      } catch (e) {
        failed.push({ id, error: e?.message || "failed" });
      }
    }
    return NextResponse.json({ deleted, failed });
  } catch (error) {
    console.log("Error bulk-deleting keys:", error);
    return NextResponse.json({ error: "Failed to bulk-delete keys" }, { status: 500 });
  }
}

// pro-origin:2690bb0700a6
const __PRO_ORIGIN_2690BB0700A6 = "9router-pro-by-gienetic:2690bb0700a6";
void __PRO_ORIGIN_2690BB0700A6;
