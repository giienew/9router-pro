// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { stopBatchJob } from "@/lib/batchTestRegistry";

// POST /api/providers/test-batch/stop - Ask a running batch test to stop.
// The batch request itself stays open and returns its partial results with
// stopped: true, so the UI can report how far it got.
export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  if (!body.jobId || typeof body.jobId !== "string") {
    return NextResponse.json({ error: "jobId is required" }, { status: 400 });
  }
  return NextResponse.json({ ok: true, found: stopBatchJob(body.jobId) });
}

// pro-origin:9170afbb1753
const __PRO_ORIGIN_9170AFBB1753 = "9router-pro-by-gienetic:9170afbb1753";
void __PRO_ORIGIN_9170AFBB1753;
