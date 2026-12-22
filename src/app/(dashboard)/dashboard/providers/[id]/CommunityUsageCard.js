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
      label: "Sisa Token",
      value: usage ? (usage.unlimited ? "Unlimited" : fmt(usage.remainingTokens)) : "…",
      accent: true,
    },
    { label: "Token Terpakai", value: usage ? fmt(usage.usedTokens) : "…" },
    { label: "Request", value: usage ? fmt(usage.requests) : "…" },
  ];

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold sm:text-lg">Usage</h2>
        <span className="text-xs text-text-muted">Supply by Nasir</span>
      </div>
      {failed ? (
        <p className="text-sm text-text-muted">Usage belum bisa dideteksi dari upstream.</p>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {tiles.map((tile) => (
            <div key={tile.label} className="min-w-0 rounded-xl bg-surface-2/60 px-3 py-2.5">
              <p className="truncate text-[11px] uppercase tracking-wide text-text-muted">{tile.label}</p>
              <p className={`truncate text-base font-semibold tabular-nums sm:text-lg ${tile.accent ? "text-primary" : ""}`}>
                {tile.value}
              </p>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
