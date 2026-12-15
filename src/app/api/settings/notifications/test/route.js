// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { sendNotification } from "@/lib/notify.js";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const results = await sendNotification("test", { title: "Test notification from 9Router Pro" });
    return NextResponse.json({ results });
  } catch (e) {
    return NextResponse.json({ error: e?.message || "failed" }, { status: 500 });
  }
}

// pro-origin:0141f2c3677a
const __PRO_ORIGIN_0141F2C3677A = "9router-pro-by-gienetic:0141f2c3677a";
void __PRO_ORIGIN_0141F2C3677A;
