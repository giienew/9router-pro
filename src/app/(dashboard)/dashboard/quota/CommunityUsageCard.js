"use client";

import { useEffect, useState } from "react";
import { Card } from "@/shared/components";

// Community provider usage: remaining tokens detected from the
// upstream /usage feed (server-side; base URL + key never shown).
const fmt = (n) =>
  n === null || n === undefined
    ? "—"
    : new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 }).format(n);

export default function CommunityUsageCard({ providerId }) {
  const [usage, setUsage] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/providers/${providerId}/community-usage`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
      .then((data) => alive && setUsage(data))
      .catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [providerId]);

  const tiles = [
    {
      label: "Sisa",
      value: usage ? (usage.unlimited ? "Unlimited" : fmt(usage.remainingTokens)) : "…",
      accent: true,
    },
    { label: "Terpakai", value: usage ? fmt(usage.usedTokens) : "…" },
    { label: "Request", value: usage ? fmt(usage.requests) : "…" },
  ];

  return (
    <Card>
      <div className="mb-4 flex items-center gap-3">
        <img src="/providers/kryzen-team.png" alt="" className="size-10 shrink-0 rounded-xl object-cover" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold leading-tight sm:text-lg">Kryzen Team Free</h2>
          <p className="text-xs leading-snug text-text-muted">Total usage · Supply by NasirXML</p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-green-500/10 px-2 py-0.5 text-[11px] font-medium text-green-600 dark:text-green-400">
          <span className="size-1.5 rounded-full bg-green-500" /> Ready
        </span>
      </div>
      {failed ? (
        <p className="text-sm text-text-muted">Usage belum bisa dideteksi dari upstream.</p>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {tiles.map((tile) => (
            <div key={tile.label} className="min-w-0 rounded-xl bg-surface-2/60 px-2.5 py-3 sm:px-3">
              <p className="text-[11px] font-medium uppercase tracking-wider text-text-muted">{tile.label}</p>
              <p className={`truncate text-[15px] font-semibold tabular-nums sm:text-lg ${tile.accent ? "text-primary" : ""}`}>
                {tile.value}
              </p>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
