// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getSettings, importDb } from "@/lib/localDb";
import { readSnapshot } from "@/lib/backup/autoBackup.js";
import { verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";
import { sanitizeSections } from "@/lib/backup/summary.js";

// Snapshot payloads carry every credential in the DB — never cache them.
const NO_STORE = { "Cache-Control": "no-store" };

const PASSWORD_HEADER = "x-9r-password";

// GET /api/settings/backup/[id] — download one snapshot's payload.
// Gated by the dashboard password, same as a database export.
export async function GET(request, { params }) {
  try {
    if (!(await verifyDashboardPassword(request.headers.get(PASSWORD_HEADER)))) {
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }
    const { id } = await params;
    const found = readSnapshot(id);
    if (!found) {
      return NextResponse.json({ error: "Snapshot not found" }, { status: 404 });
    }
    return NextResponse.json(found.payload, { headers: NO_STORE });
  } catch (error) {
    console.log("Error downloading backup snapshot:", error);
    return NextResponse.json({ error: "Failed to download snapshot" }, { status: 500 });
  }
}

// POST /api/settings/backup/[id] — restore one snapshot. The import path
// takes its own pre-import safety backup, so a restore is recoverable.
export async function POST(request, { params }) {
  try {
    const { password, applySections } = await request.json().catch(() => ({}));
    if (!(await verifyDashboardPassword(password))) {
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }
    // Same empty-selection guard as the database import: [] must not widen
    // to a full restore.
    if (applySections !== undefined && !sanitizeSections(applySections)) {
      return NextResponse.json({ error: "applySections must list at least one valid backup section" }, { status: 400 });
    }
    const { id } = await params;
    const found = readSnapshot(id);
    if (!found) {
      return NextResponse.json({ error: "Snapshot not found" }, { status: 404 });
    }
    await importDb(found.payload, { sections: applySections });
    try {
      const settings = await getSettings();
      applyOutboundProxyEnv(settings);
    } catch (err) {
      console.warn("[Settings][BackupRestore] Failed to re-apply outbound proxy env:", err);
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error restoring backup snapshot:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to restore snapshot" },
      { status: 500 }
    );
  }
}

// pro-origin:63ea4d57b85c
const __PRO_ORIGIN_63EA4D57B85C = "9router-pro-by-gienetic:63ea4d57b85c";
void __PRO_ORIGIN_63EA4D57B85C;
