// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getTokenSaverStats } from "@/lib/localDb";

// GET /api/token-saver/stats?days=14 — RTK savings aggregates for the
// Token Saver dashboard panel (9Router Pro).
export async function GET(request) {
  try {
    const days = Math.min(90, Math.max(1, Number(new URL(request.url).searchParams.get("days")) || 14));
    return NextResponse.json(await getTokenSaverStats(days));
  } catch (error) {
    console.log("Error fetching token saver stats:", error);
    return NextResponse.json({ error: "Failed to fetch stats" }, { status: 500 });
  }
}

// pro-origin:a6f4b5f9d7c8
const __PRO_ORIGIN_A6F4B5F9D7C8 = "9router-pro-by-gienetic:a6f4b5f9d7c8";
void __PRO_ORIGIN_A6F4B5F9D7C8;
