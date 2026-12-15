// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Card from "@/shared/components/Card";
import { fmt, fmtCompact } from "./format";

// R8 usage proof, inside the Usage page (no new page): an activity
// heatmap from the existing chart buckets, plus a savings view that reads
// the SAME /api/token-saver/stats source the Token Saver page uses —
// text + link, not a second savings page.
function fmtBytes(n) {
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}

export function UsageHeatmap() {
  const [buckets, setBuckets] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/usage/chart?period=30d", { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`Chart request failed (${r.status})`);
        return r.json();
      })
      .then((data) => { if (Array.isArray(data)) setBuckets(data); else setFailed(true); })
      .catch((e) => { if (e?.name !== "AbortError") setFailed(true); });
    return () => controller.abort();
  }, []);
  const max = buckets ? Math.max(1, ...buckets.map((b) => b.requests || 0)) : 1;
  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold">Activity — last 30 days</h3>
      <p className="text-xs text-text-muted mt-1">Requests per day, from existing usage history. Darker = busier.</p>
      {failed ? (
        <p className="text-sm text-red-500 mt-3" role="alert">Couldn&apos;t load activity. Refresh the page to retry.</p>
      ) : !buckets ? (
        <p className="text-sm text-text-muted mt-3">Loading…</p>
      ) : buckets.every((b) => !(b.requests || 0)) ? (
        <p className="text-sm text-text-muted mt-3">No requests in the last 30 days yet.</p>
      ) : (
        <div className="mt-3 grid grid-cols-7 gap-1 sm:grid-cols-10">
          {buckets.map((b, i) => {
            const ratio = (b.requests || 0) / max;
            const opacity = ratio === 0 ? 0.08 : 0.2 + ratio * 0.8;
            return (
              <div
                key={i}
                title={`${b.label}: ${fmt(b.requests)} requests, ${fmtCompact(b.tokens)} tokens`}
                className="aspect-square rounded-sm bg-primary"
                style={{ opacity }}
              />
            );
          })}
        </div>
      )}
    </Card>
  );
}

export function SavingsProof() {
  const [stats, setStats] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/token-saver/stats?days=14", { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`Token saver request failed (${r.status})`);
        return r.json();
      })
      .then(setStats)
      .catch((e) => { if (e?.name !== "AbortError") setFailed(true); });
    return () => controller.abort();
  }, []);
  const t = stats?.totals;
  const savedBytes = t ? (t.bytesBefore || 0) - (t.bytesAfter || 0) : 0;
  const pct = t && t.bytesBefore > 0 ? ((savedBytes / t.bytesBefore) * 100).toFixed(1) : "0";
  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold">What usage saved you</h3>
      {failed ? (
        <p className="text-sm text-red-500 mt-2" role="alert">Couldn&apos;t load savings. Refresh the page to retry.</p>
      ) : !stats ? (
        <p className="text-sm text-text-muted mt-2">Loading…</p>
      ) : (
        <>
          <p className="mt-2 text-2xl font-bold">
            {fmtBytes(Math.abs(savedBytes))}{" "}
            <span className="text-sm font-medium text-text-muted">
              {savedBytes >= 0 ? `saved (${pct}%)` : `larger after RTK (${String(pct).replace("-", "")}%)`}
            </span>
          </p>
          <p className="text-xs text-text-muted mt-1">
            RTK byte savings over the last 14 days, counted on this instance only — the same numbers as the Token Saver page.
            {t?.requests ? ` Across ${fmt(t.requests)} cached requests.` : ""}
          </p>
          <Link href="/dashboard/token-saver" className="mt-2 inline-block text-sm text-primary hover:underline">
            See the full Token Saver breakdown →
          </Link>
        </>
      )}
    </Card>
  );
}

export default function UsageProofSections() {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <UsageHeatmap />
      <SavingsProof />
    </div>
  );
}

// pro-origin:5da1e8921240
const __PRO_ORIGIN_5DA1E8921240 = "9router-pro-by-gienetic:5da1e8921240";
void __PRO_ORIGIN_5DA1E8921240;
