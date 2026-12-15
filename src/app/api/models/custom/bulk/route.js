// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { addCustomModel, deleteCustomModel } from "@/models";
import { sanitizeModelCapsOverride } from "@/shared/constants/models";
import { MAX_BULK_IMPORT_ITEMS } from "@/lib/oauth/bulkImport";

export const dynamic = "force-dynamic";

// POST /api/models/custom/bulk — bulk update/delete for custom models.
// Body: { action: "update" | "delete", items: [...] }
//   update item: { providerAlias, id, type?, name?, capsOverride? } — same
//     upsert semantics as PATCH /api/models/custom (editing a detected model
//     creates its override row; only the fields present change).
//   delete item: { providerAlias, id, type? }
// Per-item results: successes in `updated`/`deleted`, failures in `failed`
// — one bad item never aborts the rest. Capped at 50 items/request, like
// the bulk imports and the bulk key editor.
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { action, items } = body || {};
    if (action !== "update" && action !== "delete") {
      return NextResponse.json({ error: 'action must be "update" or "delete"' }, { status: 400 });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: "items[] is required" }, { status: 400 });
    }
    if (items.length > MAX_BULK_IMPORT_ITEMS) {
      return NextResponse.json(
        { error: `Bulk edit is limited to ${MAX_BULK_IMPORT_ITEMS} models per request` },
        { status: 400 }
      );
    }
    const done = [];
    const failed = [];
    for (const item of items) {
      const providerAlias = item?.providerAlias;
      const id = item?.id;
      const type = item?.type || "llm";
      const label = `${providerAlias || "?"}/${id || "?"}`;
      try {
        if (!providerAlias || !id) {
          failed.push({ key: label, error: "providerAlias and id required" });
          continue;
        }
        if (action === "delete") {
          await deleteCustomModel({ providerAlias, id, type });
          done.push(label);
          continue;
        }
        // update
        if (item.capsOverride === undefined && item.name === undefined) {
          failed.push({ key: label, error: "capsOverride or name required" });
          continue;
        }
        const cleanOverride = item.capsOverride === undefined ? undefined : sanitizeModelCapsOverride(item.capsOverride);
        if (item.capsOverride !== undefined && cleanOverride === null) {
          failed.push({ key: label, error: "capsOverride must be an object" });
          continue;
        }
        await addCustomModel({
          providerAlias, id, type,
          ...(item.name ? { name: item.name } : {}),
          ...(cleanOverride !== undefined ? { capsOverride: cleanOverride } : {}),
        });
        done.push(label);
      } catch (e) {
        failed.push({ key: label, error: e?.message || "failed" });
      }
    }
    return NextResponse.json({ [action === "delete" ? "deleted" : "updated"]: done, failed });
  } catch (error) {
    console.log("Error bulk-updating custom models:", error);
    return NextResponse.json({ error: "Failed to bulk-update custom models" }, { status: 500 });
  }
}

// pro-origin:6e74ed1ff96c
const __PRO_ORIGIN_6E74ED1FF96C = "9router-pro-by-gienetic:6e74ed1ff96c";
void __PRO_ORIGIN_6E74ED1FF96C;
