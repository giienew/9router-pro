import { NextResponse } from "next/server";
import { getCommunityProvider } from "open-sse/providers/community.js";
import { parseCommunityUsage } from "open-sse/providers/communityUsage.js";

// Community provider usage (remaining tokens), server-side only: the
// upstream base URL + shared key never reach the client. Cached 60s
// per provider so dashboard refreshes don't hammer the upstream.
const cache = new Map();
const CACHE_MS = 60_000;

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
    const res = await fetch(`${community.baseUrl}/usage?limit=1`, {
      headers: {
        Authorization: `Bearer ${community.apiKey}`,
        "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    const usage = parseCommunityUsage(await res.json());
    if (!usage) throw new Error("unrecognized usage payload");
    const data = { provider: id, ...usage, fetchedAt: new Date().toISOString() };
    cache.set(id, { at: Date.now(), data });
    return NextResponse.json(data);
  } catch {
    if (hit) return NextResponse.json({ ...hit.data, stale: true });
    return NextResponse.json({ error: "Usage unavailable" }, { status: 502 });
  }
}
