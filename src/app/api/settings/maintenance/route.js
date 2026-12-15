// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { runMaintenanceNow } from "@/lib/db/maintenance.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const settings = await getSettings();
    return NextResponse.json({ config: settings.dbMaintenance || {} }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "failed" }, { status: 500 });
  }
}

export async function POST() {
  try {
    const result = await runMaintenanceNow();
    return NextResponse.json({ result }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "failed" }, { status: 500 });
  }
}

// pro-origin:9252dbd7e1a9
const __PRO_ORIGIN_9252DBD7E1A9 = "9router-pro-by-gienetic:9252dbd7e1a9";
void __PRO_ORIGIN_9252DBD7E1A9;
