import { NextResponse } from "next/server";
import { getCommunityProvider } from "open-sse/providers/community.js";

// Community provider model catalog (auto-detect), server-side only: the
// supply base URL + key never reach the client. Cached 5 minutes.
const cache = new Map();
const CACHE_MS = 5 * 60_000;

export async function GET(_request, { params }) {
  const { id } = await params;
  const community = getCommunityProvider(id);
  if (!community) {
    return NextResponse.json({ error: "Not a community provider" }, { status: 404 });
  }
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return NextResponse.json(hit.data);
  }
  try {
    const res = await fetch(`${community.baseUrl}/models`, {
      headers: {
        Authorization: `Bearer ${community.apiKey}`,
        "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    const payload = await res.json();
    const raw = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : [];
    const models = raw
      .filter((m) => typeof m?.id === "string" && m.id.trim())
      .map((m) => ({ id: m.id, name: m.name || m.id }));
    const data = { provider: id, models, fetchedAt: new Date().toISOString() };
    cache.set(id, { at: Date.now(), data });
    return NextResponse.json(data);
  } catch {
    if (hit) return NextResponse.json({ ...hit.data, stale: true });
    return NextResponse.json({ provider: id, models: [] });
  }
}
