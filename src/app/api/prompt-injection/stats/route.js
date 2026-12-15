// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getPromptInjectStats } from "@/lib/db/repos/promptInjectStatsRepo.js";

// Prompt Injection usage stats (9Router Pro) — read-only. Written by
// the chat hook in src/sse/handlers/chat.js, buffered like the Token
// Saver stats; this route only reads (and prunes rows older than 90
// days, the same retention the stats API itself enforces).
// GET /api/prompt-injection/stats?days=14 → { days, totals }
export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    let days = parseInt(params.get("days") || "14", 10);
    if (!Number.isFinite(days)) days = 14;
    days = Math.min(90, Math.max(1, days));
    return NextResponse.json(await getPromptInjectStats(days));
  } catch (error) {
    console.error("Error fetching prompt injection stats:", error);
    return NextResponse.json({ error: "Failed to fetch prompt injection stats" }, { status: 500 });
  }
}

// pro-origin:51af540e6645
const __PRO_ORIGIN_51AF540E6645 = "9router-pro-by-gienetic:51af540e6645";
void __PRO_ORIGIN_51AF540E6645;
