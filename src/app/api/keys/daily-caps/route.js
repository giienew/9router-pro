// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getApiKeys, getApiKeyById } from "@/lib/localDb";
import { getDailyCap, getAllDailyCaps, setDailyCap, deleteDailyCap, getDailySpend, utcDayStart, cleanDailyCap } from "@/lib/dailySpendCap.js";

export const dynamic = "force-dynamic";

// GET /api/keys/daily-caps — every key's daily spend cap + today's spend.
// { day, caps: [{ id, name, dailyCapUsd, spentTodayUsd, remainingUsd }] }
export async function GET() {
  try {
    const keys = await getApiKeys();
    const caps = await getAllDailyCaps();
    const day = utcDayStart().slice(0, 10);
    const out = [];
    for (const key of keys) {
      const cap = caps[key.id] ?? null;
      const spent = cap ? await getDailySpend(key.id, key.key) : 0;
      out.push({
        id: key.id,
        name: key.name,
        dailyCapUsd: cap,
        spentTodayUsd: Math.round(spent * 100) / 100,
        remainingUsd: cap ? Math.max(0, Math.round((cap - spent) * 100) / 100) : null,
      });
    }
    return NextResponse.json({ day, caps: out });
  } catch (error) {
    console.log("Error fetching daily caps:", error);
    return NextResponse.json({ error: "Failed to fetch daily caps" }, { status: 500 });
  }
}

// POST /api/keys/daily-caps — set (or clear) one key's daily cap.
// Body: { keyId, dailyCapUsd } — dailyCapUsd null/0 clears the cap.
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { keyId, dailyCapUsd } = body || {};
    if (!keyId || typeof keyId !== "string") {
      return NextResponse.json({ error: "keyId is required" }, { status: 400 });
    }
    const existing = await getApiKeyById(keyId);
    if (!existing) return NextResponse.json({ error: "Key not found" }, { status: 404 });
    if (dailyCapUsd !== null && dailyCapUsd !== undefined && cleanDailyCap(dailyCapUsd) === null) {
      return NextResponse.json({ error: "dailyCapUsd must be a positive number (USD) or null to clear" }, { status: 400 });
    }
    const cap = await setDailyCap(keyId, dailyCapUsd);
    return NextResponse.json({ id: keyId, dailyCapUsd: cap });
  } catch (error) {
    console.log("Error setting daily cap:", error);
    return NextResponse.json({ error: "Failed to set daily cap" }, { status: 500 });
  }
}

// DELETE /api/keys/daily-caps?keyId=xxx — clear one key's daily cap.
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const keyId = searchParams.get("keyId");
    if (!keyId) return NextResponse.json({ error: "keyId is required" }, { status: 400 });
    await deleteDailyCap(keyId);
    return NextResponse.json({ success: true, id: keyId, dailyCapUsd: null });
  } catch (error) {
    console.log("Error clearing daily cap:", error);
    return NextResponse.json({ error: "Failed to clear daily cap" }, { status: 500 });
  }
}

// pro-origin:2d3b79bdd83a
const __PRO_ORIGIN_2D3B79BDD83A = "9router-pro-by-gienetic:2d3b79bdd83a";
void __PRO_ORIGIN_2D3B79BDD83A;
