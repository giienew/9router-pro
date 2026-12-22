"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, Button, ConfirmModal, Badge } from "@/shared/components";
import { formatBytes } from "@/shared/utils/adminHelpers.js";
import SpamRankingClient from "../spam/SpamRankingClient";
import { countryFlag, isBlockableIp } from "@/shared/utils/clientMeta.js";

const fmtTime = (iso) => {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString();
};

const fmtAgo = (iso) => {
  if (!iso) return "-";
  const diff = Math.floor((Date.now() - new Date(iso)) / 60000);
  if (diff < 1) return "Just now";
  if (diff < 60) return `${diff}m ago`;
  if (diff < 1440) return `${Math.floor(diff / 60)}h ago`;
  return new Date(iso).toLocaleDateString();
};

// Future counterpart of fmtAgo, for lockout expiry. fmtAgo on a future
// timestamp clamps to "Just now", which read as "locked, Just now left".
const fmtUntil = (iso) => {
  if (!iso) return "-";
  const diff = Math.ceil((new Date(iso) - Date.now()) / 60000);
  if (!Number.isFinite(diff)) return "-";
  if (diff <= 0) return "expired";
  if (diff < 60) return `${diff}m`;
  if (diff < 1440) return `${Math.floor(diff / 60)}h ${diff % 60}m`;
  return `${Math.floor(diff / 1440)}d`;
};

const fmtUptime = (sec) => {
  const s = Number(sec) || 0;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
};

async function fetchJson(url, opts) {
  const res = await fetch(url, { cache: "no-store", ...opts });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error || `Request failed (${res.status})`);
  return json;
}

function StatusDot({ ok }) {
  return (
    <span
      className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${ok ? "bg-green-500" : "bg-red-500"}`}
      title={ok ? "OK" : "Attention"}
    />
  );
}

// Big number + tiny label. Values wrap, never truncate.
function Stat({ label, value, sub }) {
  return (
    <div className="min-w-0 rounded-xl bg-bg px-3 py-3">
      <div className="text-[11px] font-medium uppercase tracking-wide text-text-muted">{label}</div>
      <div className="mt-1 break-words text-base font-bold leading-snug text-text-main">{value ?? "-"}</div>
      {sub ? <div className="mt-0.5 break-words text-[11px] leading-snug text-text-muted">{sub}</div> : null}
    </div>
  );
}

// Small requests sparkline. Reuses the spam-ranking series (same gradient
// language as the Usage chart). No new dependency.
const fmtCompact = (n) => {
  const v = Number(n) || 0;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
};

function TrafficSpark({ series, loadFailed = false }) {
  const hasData = (series || []).some((d) => (d.requests || 0) > 0);
  if (!series || !hasData) {
    return (
      <div className="flex h-24 items-center justify-center text-sm text-text-muted">
        {loadFailed ? "Couldn't load request traffic." : "No requests yet."}
      </div>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={110}>
      <AreaChart data={series} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="adminReq" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="#8B5CF6" stopOpacity={0.38} />
            <stop offset="95%" stopColor="#8B5CF6" stopOpacity={0} />
          </linearGradient>
        </defs>
        <XAxis dataKey="label" tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={24} />
        <YAxis tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }} tickLine={false} axisLine={false} width={40} allowDecimals={false} tickFormatter={fmtCompact} />
        <Tooltip contentStyle={{ backgroundColor: "var(--color-bg)", border: "none", borderRadius: "8px", fontSize: "12px" }} />
        <Area type="monotone" dataKey="requests" stroke="#8B5CF6" strokeWidth={2} fill="url(#adminReq)" dot={false} activeDot={{ r: 3 }} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

// --- Per-key monitoring detail (Admin > API Keys) ---
const ratePct = (part, total) => (total > 0 ? Math.round((Number(part || 0) / total) * 100) : 0);

// Spam flag for one key in the selected period. Thresholds need a
// minimum volume so one failed request never brands a buyer a spammer.
function keySpamFlag(u) {
  const req = Number(u?.requests || 0);
  if (!req) return { label: "No traffic", variant: "default", reasons: [] };
  const reasons = [];
  if (req >= 20 && ratePct(u.errors, req) >= 50) reasons.push(`error rate ${ratePct(u.errors, req)}%`);
  if (req >= 20 && ratePct(u.rate429, req) >= 20) reasons.push(`429 rate ${ratePct(u.rate429, req)}%`);
  if (Number(u.uniqueIps || 0) >= 10) reasons.push(`${u.uniqueIps} unique IPs`);
  return reasons.length
    ? { label: "Suspicious", variant: "warning", reasons }
    : { label: "Normal", variant: "success", reasons: [] };
}

// Tiny inline trend (requests violet, errors red) from the per-key
// series spam-ranking already buckets — no chart lib, no extra fetch.
function MiniTrend({ series }) {
  const pts = (series || []).filter((d) => d && typeof d === "object");
  const hasData = pts.some((d) => (d.requests || 0) > 0);
  if (!hasData) return <p className="text-xs text-text-muted">No traffic trend in this period.</p>;
  const W = 320, H = 64, PAD = 4;
  const max = Math.max(1, ...pts.map((d) => d.requests || 0));
  const line = (field) => pts.map((d, i) => {
    const x = PAD + (i / Math.max(1, pts.length - 1)) * (W - PAD * 2);
    const y = H - PAD - ((d[field] || 0) / max) * (H - PAD * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full" role="img" aria-label="Request trend for this key">
        <polyline points={line("requests")} fill="none" stroke="#8B5CF6" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        <polyline points={line("errors")} fill="none" stroke="#ef4444" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <div className="flex justify-between text-[11px] text-text-muted">
        <span>{pts[0]?.label || ""}</span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-[#8B5CF6]" />Requests</span>
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-red-500" />Errors</span>
        </span>
        <span>{pts[pts.length - 1]?.label || ""}</span>
      </div>
    </div>
  );
}

// Two-tap confirm for block/unblock inside key detail (same pattern as
// Traffic): first tap arms for 3s, second tap runs. 44px tap target.
function IpBlockButton({ ip, blocked, busy, onBlock, onUnblock }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  if (!isBlockableIp(ip) && !blocked) {
    return <span className="text-[11px] text-text-muted">Private / unknown — cannot block</span>;
  }
  if (armed) {
    return (
      <button type="button" disabled={busy}
        onClick={() => { setArmed(false); blocked ? onUnblock(ip) : onBlock(ip); }}
        className="flex min-h-11 items-center gap-1 rounded-full bg-red-500 px-3 text-xs font-semibold text-white disabled:opacity-50">
        <span className="material-symbols-outlined text-[16px]" aria-hidden="true">warning</span>
        {busy ? "Working…" : blocked ? "Sure? Unblock" : "Sure? Block"}
      </button>
    );
  }
  return (
    <button type="button" disabled={busy} onClick={() => setArmed(true)}
      title={`${blocked ? "Unblock" : "Block"} ${ip}. Tap twice to confirm.`}
      className={`flex min-h-11 items-center gap-1 rounded-full px-3 text-xs font-medium transition-colors disabled:opacity-50 ${blocked ? "text-green-600 hover:bg-green-500/10 dark:text-green-400" : "text-red-600 hover:bg-red-500/10 dark:text-red-400"}`}>
      <span className="material-symbols-outlined text-[16px]" aria-hidden="true">{blocked ? "lock_open" : "block"}</span>
      {busy ? "Working…" : blocked ? "Unblock" : "Block"}
    </button>
  );
}

// Admin categories. One home per feature: Traffic owns spam/abuse + IP
// blocklist, Security owns encryption/lockouts/sessions, Clean owns every
// maintenance action. Query aliases keep old/bookmarked links landing in
// the right category instead of silently falling back to Overview.
const ADMIN_TABS = [
  { id: "overview", label: "Overview", icon: "monitor_heart", description: "System status, request traffic and provider health." },
  { id: "keys", label: "API Keys", icon: "key", description: "Per-key usage, policy, quota and actions." },
  { id: "traffic", label: "Traffic", icon: "shield", description: "Spam, abuse, top callers and IP blocklist." },
  { id: "security", label: "Security", icon: "verified_user", description: "Encryption, login lockouts and dashboard sessions." },
  { id: "clean", label: "Clean", icon: "cleaning_services", description: "Caches, breakers, backups, logs and restart." },
];
const ADMIN_TAB_ALIASES = {
  system: "overview",
  health: "overview",
  apikey: "keys",
  "api-keys": "keys",
  spam: "traffic",
  abuse: "traffic",
  sessions: "security",
  maintenance: "clean",
  settings: "clean",
};
// Per-key IP access (Admin): "Hanya IP ini" = allowlist (empty = all IPs
// may use the key), "Blok IP" = denylist for this key only. Exact IP or
// IPv4 CIDR (203.0.113.0/24). Saves immediately on add/remove.
function IpListRow({ label, hint, entries, tone, onAdd, onRemove, busy }) {
  const [draft, setDraft] = useState("");
  const submit = () => {
    const v = draft.trim();
    if (!v) return;
    setDraft("");
    onAdd(v);
  };
  return (
    <div className="min-w-0">
      <div className="text-xs font-medium text-text-main">{label}</div>
      <p className="mt-0.5 text-[11px] text-text-muted">{hint}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {entries.map((ip) => (
          <span key={ip} className={`flex items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1.5 font-mono text-xs ${tone}`}>
            {ip}
            <button type="button" disabled={busy} onClick={() => onRemove(ip)} aria-label={`Hapus ${ip}`}
              className="rounded-full p-0.5 opacity-70 transition-opacity hover:opacity-100">
              <span className="material-symbols-outlined block leading-none" style={{ fontSize: "12px" }}>close</span>
            </button>
          </span>
        ))}
        <span className="flex items-center gap-1">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }}
            placeholder="203.0.113.7"
            inputMode="decimal"
            className="w-32 rounded-lg border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-text-main outline-none transition-colors focus:border-brand-500"
          />
          <Button variant="outline" size="xs" disabled={busy || !draft.trim()} onClick={submit}>Tambah</Button>
        </span>
      </div>
    </div>
  );
}

const resolveAdminTab = (value) => {
  const tab = ADMIN_TAB_ALIASES[value] || value;
  return ADMIN_TABS.some((t) => t.id === tab) ? tab : "overview";
};

// One confirm modal drives every maintenance action.
const MAINTENANCE_ACTIONS = [
  { id: "clear-all-caches", icon: "cleaning_services", title: "Clear all caches", confirmTitle: "Clear all caches?", confirmMessage: "Clears the semantic cache (all models), the models-list cache, latency stats and the monitoring cache. In-flight requests are unaffected; the next requests just rebuild the caches." },
  { id: "clear-semantic", icon: "psychology", title: "Clear semantic cache", confirmTitle: "Clear semantic cache?", confirmMessage: "Removes every entry from the semantic (similar-prompt) cache. Cached answers will be recomputed on the next matching prompt." },
  { id: "reset-breakers", icon: "power", title: "Reset all breakers", danger: true, confirmTitle: "Reset ALL provider breakers?", confirmMessage: "This clears every open / half-open breaker and all per-model cooldowns at once. Every provider is immediately retried. Only do this after the upstream outage is actually over, or the failures will trip the breakers again." },
  { id: "refresh-tokens", icon: "autorenew", title: "Refresh tokens now", confirmTitle: "Run token refresh now?", confirmMessage: "Runs one background refresh tick immediately for every OAuth connection whose token is close to expiry. Safe to run any time." },
  { id: "vacuum", icon: "database", title: "VACUUM database", confirmTitle: "VACUUM the database?", confirmMessage: "Runs SQLite VACUUM to reclaim free space. It briefly locks the database. Requests may wait a moment on a large DB." },
  { id: "backup-now", icon: "backup", title: "Backup now", confirmTitle: "Create a backup now?", confirmMessage: "Takes a timestamped snapshot of the current database export. It appears in the Settings backup list and restores through the normal import path." },
  { id: "disk-cleanup", icon: "delete_sweep", title: "Disk cleanup", confirmTitle: "Run disk cleanup?", confirmMessage: "Deletes deploy tarballs older than the newest two, DB safety backups older than the newest three, and auto-backup snapshots beyond the configured keep count. The newest backups, the restore path, are never touched." },
  { id: "clear-logs", icon: "article", title: "Clear console log", confirmTitle: "Clear the console log buffer?", confirmMessage: "Empties the in-memory console log shown on the Console Log page. PM2 on-disk logs are untouched. Use Flush PM2 logs for those." },
  { id: "clear-pm2-logs", icon: "description", title: "Flush PM2 logs", confirmTitle: "Flush PM2 logs?", confirmMessage: "Runs pm2 flush, truncating the on-disk logs of every PM2 process. Only works where PM2 manages the app." },
];

export default function AdminClient() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const activeTab = resolveAdminTab(searchParams.get("tab"));
  const [loading, setLoading] = useState(true);
  const [trafficRefreshNonce, setTrafficRefreshNonce] = useState(0);
  const loadedTabsRef = useRef(new Set());
  const tabRefs = useRef({});
  const [error, setError] = useState("");
  const [system, setSystem] = useState(null);
  const [health, setHealth] = useState(null);
  const [monitoring, setMonitoring] = useState(null);
  const [security, setSecurity] = useState(null);
  const [keys, setKeys] = useState([]);
  const [series, setSeries] = useState(null);
  const [spamData, setSpamData] = useState(null);
  const [keyPeriod, setKeyPeriod] = useState("7d");
  const [keysLoadFailed, setKeysLoadFailed] = useState(false);
  const [seriesLoadFailed, setSeriesLoadFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(null);
  const [pending, setPending] = useState(null);
  const [pendingKey, setPendingKey] = useState(null);
  const [expandedKeyId, setExpandedKeyId] = useState(null);
  const [busyIp, setBusyIp] = useState(null);
  const [restartState, setRestartState] = useState(null);
  const restartTimer = useRef(null);

  // Lazy per category: opening Admin only fetches the active tab's data.
  // Traffic's SpamRankingClient fetches itself when mounted; Clean needs
  // no data up front (system is fetched only for restart context).
  const loadTab = useCallback(async (tab, { force = false } = {}) => {
    if (!force && loadedTabsRef.current.has(tab)) return;
    if (tab === "traffic") {
      loadedTabsRef.current.add(tab);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      if (tab === "overview") {
        const [sys, hlth, mon, spam] = await Promise.all([
          fetchJson("/api/admin/system").catch((e) => { throw new Error(`System status: ${e.message}`); }),
          fetchJson("/api/health").catch(() => null),
          fetchJson("/api/monitoring").catch(() => null),
          fetchJson("/api/spam-ranking?period=7d").then((d) => { setSeriesLoadFailed(false); return d; }).catch(() => { setSeriesLoadFailed(true); return null; }),
        ]);
        setSystem(sys);
        setHealth(hlth);
        setMonitoring(mon);
        setSeries(spam?.series || null);
        if (keyPeriod === "7d") setSpamData(spam || null);
      } else if (tab === "keys") {
        const [keyData, spam] = await Promise.all([
          // Partial failures keep the page usable but must not masquerade
          // as empty data ("No API keys yet" when /api/keys just failed).
          fetchJson("/api/keys").then((d) => { setKeysLoadFailed(false); return d; }).catch(() => { setKeysLoadFailed(true); return { keys: [] }; }),
          fetchJson(`/api/spam-ranking?period=${encodeURIComponent(keyPeriod)}`).catch(() => null),
        ]);
        setKeys(keyData?.keys || []);
        setSpamData(spam || null);
        if (keyPeriod === "7d") setSeries(spam?.series || null);
      } else if (tab === "security") {
        setSecurity(await fetchJson("/api/admin/security").catch((e) => { throw new Error(`Security center: ${e.message}`); }));
      } else if (tab === "clean") {
        if (!system || force) setSystem(await fetchJson("/api/admin/system").catch(() => system));
      }
      loadedTabsRef.current.add(tab);
    } catch (e) {
      setError(e?.message || "Failed to load Admin");
    } finally {
      setLoading(false);
    }
  }, [keyPeriod, system]);

  // Lazy category data is an external-system sync keyed by the URL tab.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { loadTab(activeTab); }, [activeTab, loadTab]);

  // Keep the active category visible in the horizontally scrolling navbar
  // on phones (deep link to Clean must not hide its own tab off-screen).
  useEffect(() => {
    tabRefs.current[activeTab]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab]);

  const selectTab = useCallback((tab) => {
    if (tab === activeTab) return;
    const params = new URLSearchParams(searchParams);
    params.set("tab", tab);
    router.push(`${pathname}?${params.toString()}`, { scroll: false });
  }, [activeTab, pathname, router, searchParams]);

  const refreshActiveTab = useCallback(() => {
    if (activeTab === "traffic") {
      setTrafficRefreshNonce((n) => n + 1);
      return;
    }
    loadTab(activeTab, { force: true });
  }, [activeTab, loadTab]);

  const onTabKeyDown = (event, index) => {
    let nextIndex = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % ADMIN_TABS.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + ADMIN_TABS.length) % ADMIN_TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = ADMIN_TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = ADMIN_TABS[nextIndex].id;
    selectTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  const refreshSpam = useCallback(async (period) => {
    const spam = await fetchJson(`/api/spam-ranking?period=${encodeURIComponent(period)}`);
    setSpamData(spam);
    // Overview sparkline is labelled 7 days; another key period must
    // not silently relabel its series.
    if (period === "7d") setSeries(spam?.series || null);
    return spam;
  }, []);

  async function changeKeyPeriod(period) {
    setKeyPeriod(period);
    try {
      await refreshSpam(period);
    } catch (e) {
      setNotice(`Key usage period failed: ${e?.message || "unknown error"}`);
    }
  }

  // Block/unblock straight from a key's IP list. Same endpoint Traffic
  // uses; private/loopback/Tailscale IPs are refused server-side too.
  async function blockKeyIp(ip, country) {
    setBusyIp(ip);
    try {
      await fetchJson("/api/blocked-ips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ip, country }),
      });
      setNotice(`IP ${ip} blocked. It now gets 403 on every public LLM endpoint.`);
      await refreshSpam(keyPeriod).catch(() => {});
    } catch (e) {
      setNotice(`Block failed: ${e?.message || "unknown error"}`);
    } finally {
      setBusyIp(null);
    }
  }

  async function unblockKeyIp(ip) {
    setBusyIp(ip);
    try {
      await fetchJson(`/api/blocked-ips?ip=${encodeURIComponent(ip)}`, { method: "DELETE" });
      setNotice(`IP ${ip} unblocked.`);
      await refreshSpam(keyPeriod).catch(() => {});
    } catch (e) {
      setNotice(`Unblock failed: ${e?.message || "unknown error"}`);
    } finally {
      setBusyIp(null);
    }
  }
  useEffect(() => () => { if (restartTimer.current) clearInterval(restartTimer.current); }, []);

  async function refreshSecurity({ notifyFailure = false } = {}) {
    try {
      setSecurity(await fetchJson("/api/admin/security"));
    } catch (e) {
      if (notifyFailure) setNotice(`Security re-check failed: ${e?.message || "unknown error"}`);
    }
  }

  async function recheckSecurity() {
    setBusy("sec-refresh");
    try { await refreshSecurity({ notifyFailure: true }); } finally { setBusy(null); }
  }

  async function runMaintenance(actionId, extra = {}) {
    setBusy(actionId);
    setNotice("");
    try {
      const json = await fetchJson("/api/admin/maintenance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: actionId, ...extra }),
      });
      const r = json?.result || {};
      let msg = `${actionId} done.`;
      if (actionId === "clear-semantic" || actionId === "clear-all-caches") {
        const n = actionId === "clear-semantic" ? r.removed : r?.semantic?.removed;
        msg = `Semantic cache cleared. ${n ?? 0} entries removed.`;
      } else if (actionId === "clear-latency") msg = `Latency cache cleared. ${r.cleared ?? 0} cached periods dropped.`;
      else if (actionId === "clear-monitoring") msg = `Monitoring cache ${r.cleared ? "cleared" : "was already empty"}.`;
      else if (actionId === "clear-models") msg = "Models caches cleared.";
      else if (actionId === "clear-logs") msg = `Console log buffer cleared. ${r.clearedLines ?? 0} lines removed.`;
      else if (actionId === "clear-pm2-logs") msg = "PM2 logs flushed.";
      else if (actionId === "reset-breakers") msg = `Breakers reset. ${r.resetProviders ?? 0} provider(s) re-opened.`;
      else if (actionId === "vacuum") msg = `VACUUM ${r.vacuum}${r.freedBytes != null ? `, freed ${formatBytes(r.freedBytes)}` : ""}.`;
      else if (actionId === "backup-now") msg = `Backup created. ${r?.snapshot?.id || "snapshot saved"}.`;
      else if (actionId === "disk-cleanup") msg = `Disk cleanup freed ${formatBytes(r.freedBytes || 0)}.`;
      else if (actionId === "refresh-tokens") msg = `Token refresh tick done. ${r.dueConnections ?? 0} connection(s) were due.`;
      setNotice(msg);
      if (loadedTabsRef.current.has("security")) await refreshSecurity();
    } catch (e) {
      setNotice(`Failed: ${e?.message || actionId}`);
    } finally {
      setBusy(null);
      setPending(null);
    }
  }

  async function doRestart() {
    setBusy("restart");
    setNotice("");
    setRestartState({ phase: "waiting", buildId: system?.buildId || null });
    try {
      const json = await fetchJson("/api/admin/maintenance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restart" }),
      });
      setNotice(`Restarting PM2 process "${json?.process || "9router-pro"}". Waiting for it to come back.`);
      const beforeBuild = system?.buildId;
      let startedAt = Date.now();
      restartTimer.current = setInterval(async () => {
        if (document.hidden) { startedAt += 3000; return; }
        if (Date.now() - startedAt > 90000) {
          clearInterval(restartTimer.current);
          setRestartState({ phase: "timeout", buildId: beforeBuild });
          setNotice("Restart: no response after 90s. Check the System status card or PM2 on the host.");
          setBusy(null);
          return;
        }
        try {
          const sys = await fetchJson("/api/admin/system");
          setSystem(sys);
          if (sys?.buildId && beforeBuild && sys.buildId !== beforeBuild) {
            clearInterval(restartTimer.current);
            setRestartState({ phase: "back", buildId: sys.buildId });
            setNotice(`Back online. New BUILD_ID ${sys.buildId}.`);
            setBusy(null);
          } else if (sys?.appUptimeSec != null && sys.appUptimeSec < 60) {
            clearInterval(restartTimer.current);
            setRestartState({ phase: "back", buildId: sys?.buildId || null });
            setNotice(`Back online. App uptime ${sys.appUptimeSec}s${sys?.buildId ? `, BUILD_ID ${sys.buildId}` : ""}.`);
            setBusy(null);
          }
        } catch {}
      }, 3000);
    } catch (e) {
      setRestartState(null);
      setNotice(`Restart failed: ${e?.message || "unknown error"}`);
      setBusy(null);
    } finally {
      setPending(null);
    }
  }

  async function revokeSessions() {
    setBusy("revoke");
    try {
      const json = await fetchJson("/api/admin/sessions/revoke", { method: "POST" });
      setNotice(`All other dashboard sessions revoked (token epoch ${json?.tokenVersion}). This session was re-issued and stays logged in.`);
      await refreshSecurity();
    } catch (e) {
      setNotice(`Revoke failed: ${e?.message || "unknown error"}`);
    } finally {
      setBusy(null);
      setPending(null);
    }
  }

  async function unlockIp(ip) {
    setBusy(`unlock-${ip}`);
    try {
      await fetchJson("/api/admin/security", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unlock", ip }),
      });
      setNotice(`Lockout cleared for ${ip}.`);
      await refreshSecurity();
    } catch (e) {
      setNotice(`Unlock failed: ${e?.message || "unknown error"}`);
    } finally {
      setBusy(null);
    }
  }

  async function keyAction(key, kind) {
    setBusy(`${kind}-${key.id}`);
    try {
      if (kind === "pause" || kind === "resume") {
        await fetchJson(`/api/keys/${key.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isActive: kind === "resume" }),
        });
        setNotice(`Key "${key.name}" ${kind === "pause" ? "paused" : "resumed"}.`);
      } else if (kind === "regenerate") {
        await fetchJson(`/api/keys/${key.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ regenerate: true }),
        });
        setNotice(`Key "${key.name}" regenerated. The new value is NOT shown anywhere (masked-only reads). Update your clients from the Endpoint page, which shows the one-time value on creation only.`);
      } else if (kind === "delete") {
        await fetchJson(`/api/keys/${key.id}`, { method: "DELETE" });
        setNotice(`Key "${key.name}" deleted.`);
      } else if (kind === "reset-usage") {
        await fetchJson(`/api/keys/${key.id}/reset`, { method: "POST" });
        setNotice(`Usage counter reset for "${key.name}".`);
      }
      try {
        const data = await fetchJson("/api/keys");
        setKeys(data?.keys || []);
        setKeysLoadFailed(false);
      } catch {
        // The action above already succeeded (a regenerate must not be
        // retried because the list refresh hiccuped).
        setNotice((prev) => `${prev} The key list couldn't refresh — use Refresh above.`);
      }
    } catch (e) {
      setNotice(`Key action failed: ${e?.message || "unknown error"}`);
    } finally {
      setBusy(null);
      setPendingKey(null);
    }
  }

  async function saveIpPolicy(key, next) {
    setBusy(`ip-${key.id}`);
    try {
      const data = await fetchJson(`/api/keys/${key.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ipPolicy: next }),
      });
      setKeys((prev) => prev.map((k) => (k.id === key.id ? { ...k, ipPolicy: data?.key?.ipPolicy || null } : k)));
      setNotice(`IP access updated for "${key.name}".`);
    } catch (e) {
      setNotice(`IP access failed: ${e?.message || "unknown error"}`);
    } finally {
      setBusy(null);
    }
  }

  const blockedIpSet = new Set((spamData?.blocked || []).map((b) => b.ip));
  // Match a dashboard key to its spam-ranking row: exact masked value
  // first (legacy plaintext keys), then last4 (hashed keys only expose
  // last4; presented keys mask as prefix***last4).
  const keyUsage = (k) => {
    const rows = spamData?.byKey || [];
    return rows.find((r) => k.keyMasked && r.apiKeyMasked === k.keyMasked)
      || rows.find((r) => k.last4 && String(r.apiKeyMasked || "").endsWith(k.last4))
      || null;
  };

  const renderQuota = (k) => {
    if (!k.quota) return <span className="text-xs text-text-muted">No quota</span>;
    const used = Number(k.quotaUsed || 0);
    const limit = Number(k.quota.limit || 0);
    const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
    return (
      <div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg">
          <div className="h-full rounded-full bg-gradient-to-r from-violet-500 to-pink-500" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1 text-xs text-text-muted">
          {used.toLocaleString()} / {limit.toLocaleString()} · {Math.max(0, limit - used).toLocaleString()} left
          {k.limitsUsage?.rpmUsed != null ? `, ${k.limitsUsage.rpmUsed} rpm` : ""}
        </div>
      </div>
    );
  };

  const renderKeyActions = (k) => (
    <div className="flex flex-wrap gap-1.5 [&_button]:min-h-11">
      {k.isActive === false ? (
        <Button variant="secondary" size="xs" loading={busy === `resume-${k.id}`} onClick={() => keyAction(k, "resume")}>Resume</Button>
      ) : (
        <Button variant="secondary" size="xs" loading={busy === `pause-${k.id}`} onClick={() => keyAction(k, "pause")}>Pause</Button>
      )}
      <Button variant="outline" size="xs" loading={busy === `reset-usage-${k.id}`} onClick={() => keyAction(k, "reset-usage")} disabled={!k.quota}>Reset usage</Button>
      <Button
        variant="outline" size="xs"
        onClick={() => setPendingKey({ key: k, kind: "regenerate", title: "Regenerate this key?", message: `This replaces the value of "${k.name}". The new value is NOT shown anywhere. Key reads are masked-only, so update your clients right away from the Endpoint page flow. The old value stops working immediately.` })}
      >
        Regenerate
      </Button>
      <Link href="/dashboard/endpoint" className="inline-flex"><Button variant="outline" size="xs">Edit</Button></Link>
      <Button variant="outline" size="xs" loading={busy === `delete-${k.id}`}
        onClick={() => setPendingKey({ key: k, kind: "delete", title: "Delete this key?", message: `Delete "${k.name}" permanently? Clients using it stop working immediately. Usage history is kept.` })}>
        Delete
      </Button>
    </div>
  );

  const renderKeyDetail = (k, u) => {
    const req = Number(u?.requests || 0);
    const flag = keySpamFlag(u);
    const ipRows = (u?.ipBreakdown?.length ? u.ipBreakdown : (u?.ips || []).map((ip) => ({ ip, requests: 0, errors: 0, rate429: 0, lastSeen: null })));
    const capLeft = k.dailyCapUsd ? Math.max(0, Number(k.dailyCapUsd) - Number(k.dailySpentUsd || 0)) : null;
    return (
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border border-border-subtle bg-bg p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={flag.variant} size="sm">{flag.label}</Badge>
          {flag.reasons.length ? <span className="text-xs text-text-muted">{flag.reasons.join(" · ")}</span> : null}
          <span className="ml-auto text-xs text-text-muted">
            Last used {k.lastUsedAt ? fmtAgo(k.lastUsedAt) : u?.lastSeen ? fmtAgo(u.lastSeen) : "never"}
            {k.lastIp ? <span className="font-mono"> · {k.lastIp}</span> : null}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          <Stat label={`Requests (${keyPeriod})`} value={req.toLocaleString()} />
          <Stat label="Errors" value={Number(u?.errors || 0).toLocaleString()} sub={req ? `${ratePct(u?.errors, req)}% error rate` : ""} />
          <Stat label="429s" value={Number(u?.rate429 || 0).toLocaleString()} sub={req ? `${ratePct(u?.rate429, req)}% rate` : ""} />
          <Stat label="Tokens" value={fmtCompact(u?.tokens || 0)} />
          <Stat label="Cost" value={`$${Number(u?.cost || 0).toFixed(4)}`} />
          <Stat label="Unique IPs" value={Number(u?.uniqueIps ?? ipRows.length).toLocaleString()} />
        </div>
        <MiniTrend series={u?.series} />
        <div className="grid gap-2 text-xs text-text-muted sm:grid-cols-2">
          <div className="min-w-0">
            <div className="mb-1 font-medium uppercase tracking-wide">Quota / cap left</div>
            {renderQuota(k)}
            {k.dailyCapUsd ? <div className="mt-1">Daily cap ${Number(k.dailySpentUsd || 0).toFixed(2)} / ${Number(k.dailyCapUsd).toFixed(2)} · ${capLeft.toFixed(2)} left today</div> : <div className="mt-1">No daily spend cap</div>}
          </div>
          <div className="min-w-0">
            <div className="mb-1 font-medium uppercase tracking-wide">Policy</div>
            <div>{k.limits ? [k.limits.rpm && `${k.limits.rpm} rpm`, k.limits.tpm && `${k.limits.tpm} tpm`, k.limits.rph && `${k.limits.rph} rph`, k.limits.rpd && `${k.limits.rpd} rpd`, k.limits.maxConcurrent && `${k.limits.maxConcurrent} concurrent`].filter(Boolean).join(" · ") || "Limits set" : "No rate limits"}</div>
            <div>{k.expiresAt ? `Expires ${new Date(k.expiresAt).toLocaleDateString()}` : "No expiry"}</div>
            <div>{k.accessRestricted ? "Restricted models" : "All models"}</div>
            <div>{k.limits?.scope === "ip" ? "Limits per IP" : k.limits ? "Limits shared (per key)" : ""}</div>
            <div>{k.ipPolicy?.allowed?.length ? `Only ${k.ipPolicy.allowed.length} IP(s) allowed` : "All IPs allowed"}{k.ipPolicy?.blocked?.length ? ` · ${k.ipPolicy.blocked.length} IP(s) blocked` : ""}</div>
          </div>
        </div>
        <div className="border-t border-border-subtle pt-3">
          <div className="mb-2 text-xs font-medium uppercase tracking-wide text-text-muted">IP access — key ini saja</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <IpListRow
              label="Hanya IP ini"
              hint="Kosong = semua IP boleh. Isi = cuma IP ini yang bisa pakai key."
              entries={k.ipPolicy?.allowed || []}
              tone="border-emerald-500/30 bg-emerald-500/5 text-text-main"
              busy={busy === `ip-${k.id}`}
              onAdd={(ip) => saveIpPolicy(k, { allowed: [...(k.ipPolicy?.allowed || []), ip], blocked: k.ipPolicy?.blocked || [] })}
              onRemove={(ip) => saveIpPolicy(k, { allowed: (k.ipPolicy?.allowed || []).filter((e) => e !== ip), blocked: k.ipPolicy?.blocked || [] })}
            />
            <IpListRow
              label="Blok IP"
              hint="IP ini ditolak pakai key ini. IP lain tidak terpengaruh."
              entries={k.ipPolicy?.blocked || []}
              tone="border-red-500/30 bg-red-500/5 text-text-main"
              busy={busy === `ip-${k.id}`}
              onAdd={(ip) => saveIpPolicy(k, { allowed: k.ipPolicy?.allowed || [], blocked: [...(k.ipPolicy?.blocked || []), ip] })}
              onRemove={(ip) => saveIpPolicy(k, { allowed: k.ipPolicy?.allowed || [], blocked: (k.ipPolicy?.blocked || []).filter((e) => e !== ip) })}
            />
          </div>
        </div>
        <div className="border-t border-border-subtle pt-3">
          <div className="mb-1 text-xs font-medium uppercase tracking-wide text-text-muted">IPs using this key ({keyPeriod})</div>
          {ipRows.length === 0 ? (
            <p className="text-xs text-text-muted">No IP traffic recorded for this key in this period.</p>
          ) : (
            <ul className="divide-y divide-border-subtle/60">
              {ipRows.map((row) => {
                const blocked = blockedIpSet.has(row.ip);
                return (
                  <li key={row.ip} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-xs text-text-main">
                      <span aria-hidden="true">{row.flag || countryFlag(row.country) || "🌐"}</span>
                      <span className="break-all">{row.ip}</span>
                      {row.country && row.country !== "unknown" ? <span className="text-text-muted">({row.country})</span> : null}
                    </span>
                    {blocked ? <Badge variant="error" size="sm">Blocked</Badge> : null}
                    <span className="text-xs text-text-muted">
                      {Number(row.requests || 0).toLocaleString()} req · {Number(row.errors || 0).toLocaleString()} err · {Number(row.rate429 || 0).toLocaleString()} 429
                      {row.lastSeen ? ` · ${fmtAgo(row.lastSeen)}` : ""}
                    </span>
                    <span className="ml-auto">
                      <IpBlockButton ip={row.ip} blocked={blocked} busy={busyIp === row.ip}
                        onBlock={(ip) => blockKeyIp(ip, row.country)} onUnblock={unblockKeyIp} />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {Number(u?.uniqueIps || 0) > ipRows.length ? (
            <p className="mt-1 text-[11px] text-text-muted">Showing top {ipRows.length} of {u.uniqueIps} IPs. Full list in Traffic.</p>
          ) : null}
        </div>
      </div>
    );
  };

  const enc = security?.encryption;
  const locked = (security?.lockouts || []).filter((l) => l.locked);
  const pm2Target = system?.pm2?.target;
  const restartLabel = restartState?.phase === "back" ? "Back online" : restartState?.phase === "waiting" ? "Restarting" : restartState?.phase === "timeout" ? "No response (90s)" : "-";

  return (
    <div className="flex min-w-0 flex-col gap-4 px-1 sm:px-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-text-main">Admin</h1>
        <Button variant="secondary" size="sm" icon="refresh" onClick={refreshActiveTab} loading={loading && activeTab !== "traffic"}>Refresh</Button>
      </div>

      <div className="sticky top-0 z-20 -mx-1 bg-bg/90 px-1 py-2 backdrop-blur">
        <nav aria-label="Admin categories" className="overflow-x-auto rounded-[18px] border border-border-subtle bg-surface p-1 shadow-[var(--shadow-soft)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div role="tablist" aria-label="Admin categories" className="flex gap-1 sm:min-w-max">
            {ADMIN_TABS.map((tab, index) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(node) => { tabRefs.current[tab.id] = node; }}
                  id={`admin-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`admin-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => selectTab(tab.id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                  className={`flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[14px] px-1.5 text-[13px] font-medium sm:flex-none sm:gap-2 sm:px-3.5 sm:text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 ${selected ? "bg-brand-500 text-white" : "text-text-muted hover:bg-surface-2 hover:text-text-main"}`}
                >
                  <span className="material-symbols-outlined hidden text-[19px] min-[480px]:inline-block" aria-hidden="true">{tab.icon}</span>
                  {tab.label}
                </button>
              );
            })}
          </div>
        </nav>
        <p className="px-2 pt-2 text-xs text-text-muted">{ADMIN_TABS.find((tab) => tab.id === activeTab)?.description}</p>
      </div>

      {error && (
        <Card><p className="text-sm text-red-500" role="alert">{error}</p></Card>
      )}
      {notice && (
        <Card><p className="text-sm text-text-main" role="status">{notice}</p></Card>
      )}

      {activeTab === "overview" && (
        <section role="tabpanel" id="admin-panel-overview" aria-labelledby="admin-tab-overview" className="flex min-w-0 flex-col gap-4">
        <Card title="System status" subtitle="Live" icon="monitor_heart">
          {loading && !system ? (
            <p className="text-sm text-text-muted">Loading…</p>
          ) : system ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              <Stat label="Version" value={system.version ? `v${system.version}` : "-"} sub={system.buildId ? `BUILD ${system.buildId.slice(0, 12)}` : "BUILD unknown"} />
              <Stat label="App uptime" value={fmtUptime(system.appUptimeSec)} sub={`Host ${fmtUptime(system.uptimeSec)}`} />
              <Stat label="Memory" value={system.memory ? `${formatBytes(system.memory.totalBytes - system.memory.freeBytes)} / ${formatBytes(system.memory.totalBytes)}` : "-"} sub={system.memory ? `RSS ${formatBytes(system.memory.rssBytes)}` : ""} />
              <Stat label="Disk" value={system.disk ? `${formatBytes(system.disk.usedBytes)} / ${formatBytes(system.disk.totalBytes)}` : "-"} sub={system.disk ? `${formatBytes(system.disk.availBytes)} free` : "df unavailable"} />
              <Stat label="PM2" value={system.pm2?.available ? (pm2Target ? pm2Target.status || "online" : "No 9router process") : "Not available"} sub={pm2Target ? pm2Target.name : system.pm2?.available ? `${(system.pm2.processes || []).length} process(es)` : "Restart unavailable here"} />
            </div>
          ) : (
            <p className="text-sm text-text-muted">System status unavailable.</p>
          )}
          <div className="mt-3">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wide text-text-muted">Requests, last 7 days</span>
              {restartState?.phase ? <span className="text-[11px] text-text-muted">Restart: {restartLabel}</span> : null}
            </div>
            <TrafficSpark series={series} loadFailed={seriesLoadFailed} />
          </div>
        </Card>

        <Card title="System health" subtitle="Connections, breakers, providers." icon="health_and_safety">
          {monitoring ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              <Stat label="Connections" value={`${monitoring.providers?.active ?? 0} / ${monitoring.providers?.total ?? 0}`} sub={`${monitoring.combos?.total ?? 0} combos, ${monitoring.keys?.total ?? 0} keys`} />
              <Stat label="Database" value={monitoring.health?.db === "ok" ? "OK" : "Error"} sub={`Breakers open: ${monitoring.health?.breakersOpen ?? "?"}`} />
              <Stat label="Breakers" value={health ? `${health.checks?.breakers?.open ?? 0} open, ${health.checks?.breakers?.halfOpen ?? 0} half` : "-"} sub={health ? `${health.checks?.breakers?.preTrip ?? 0} pre-trip, ${health.checks?.breakers?.total ?? 0} tracked` : ""} />
              <Stat label="Fastest provider" value={monitoring.fastest ? `${monitoring.fastest.name} (${monitoring.fastest.p50Ms}ms)` : "No data"} sub={monitoring.fastest ? `${monitoring.fastest.samples} samples (7d)` : ""} />
              <Stat label="Most used" value={monitoring.mostUsed ? `${monitoring.mostUsed.name} (${Number(monitoring.mostUsed.requests || 0).toLocaleString()})` : "No data"} sub={monitoring.mostUsed ? `${Number(monitoring.mostUsed.tokens || 0).toLocaleString()} tokens (7d)` : ""} />
              <Stat label="Proxy pools" value={`${monitoring.proxies?.activePools ?? 0} / ${monitoring.proxies?.pools ?? 0}`} sub={`${(monitoring.proxies?.totalProxies || 0).toLocaleString()} proxies`} />
              <Stat label="Most keys" value={monitoring.mostKeys ? `${monitoring.mostKeys.name} (${monitoring.mostKeys.total})` : "-"} sub="Provider holding the most keys" />
              <Stat label="Most-used key" value={monitoring.mostUsedKey?.name || "-"} sub={monitoring.mostUsedKey ? `${Number(monitoring.mostUsedKey.requests || 0).toLocaleString()} requests (7d)` : ""} />
            </div>
          ) : (
            <p className="text-sm text-text-muted">{loading ? "Loading…" : "Monitoring data unavailable."}</p>
          )}
        </Card>
        </section>
      )}

      {activeTab === "keys" && (
        <section role="tabpanel" id="admin-panel-keys" aria-labelledby="admin-tab-keys" className="flex min-w-0 flex-col gap-4">
        <Card title="Key management" subtitle="Per-key usage, policy and actions. Masked values only." icon="key">
          <div className="mb-3 flex flex-wrap items-center gap-1">
            {["24h", "7d", "30d", "all"].map((period) => (
              <button key={period} type="button" onClick={() => changeKeyPeriod(period)}
                className={`min-h-11 rounded-md px-3 text-xs font-medium ${keyPeriod === period ? "bg-brand-500 text-white" : "text-text-muted hover:text-text-main"}`}>
                {period === "all" ? "All" : period.toUpperCase()}
              </button>
            ))}
            <span className="ml-2 text-xs text-text-muted">Usage period</span>
          </div>
          {keys.length === 0 ? (
            <p className="text-sm text-text-muted">{loading ? "Loading…" : keysLoadFailed ? "Couldn't load API keys — use Refresh above to retry." : "No API keys yet. Create one on the Endpoint and Keys page."}</p>
          ) : (
            <>
              {/* Mobile: one card per key — status and actions always
                  visible, no horizontal scroll (owner screenshot cut
                  the Status/Actions columns off on phones). */}
              <ul className="flex flex-col gap-2 lg:hidden">
                {keys.map((k) => {
                  const u = keyUsage(k);
                  const expanded = expandedKeyId === k.id;
                  const flag = keySpamFlag(u);
                  return (
                    <li key={k.id} className="min-w-0 rounded-xl border border-border-subtle bg-surface p-3">
                      <button type="button" aria-expanded={expanded}
                        onClick={() => setExpandedKeyId(expanded ? null : k.id)}
                        className="flex min-h-11 w-full min-w-0 items-center gap-2 text-left">
                        <span className="min-w-0 flex-1">
                          <span className="block break-words font-medium text-text-main">{k.name || k.id}</span>
                          <span className="block font-mono text-[11px] text-text-muted">{k.keyMasked || k.last4 || "-"}</span>
                        </span>
                        {flag.label === "Suspicious" ? <Badge variant="warning" size="sm">Suspicious</Badge> : null}
                        {k.isActive === false ? <Badge>Paused</Badge> : <Badge variant="success">Active</Badge>}
                        <span className={`material-symbols-outlined shrink-0 text-text-muted transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden="true">expand_more</span>
                      </button>
                      <div className="mt-1 text-xs text-text-main">
                        {Number(u?.requests || 0).toLocaleString()} req · {Number(u?.errors || 0).toLocaleString()} err · {Number(u?.rate429 || 0).toLocaleString()} 429
                        <span className="text-text-muted"> · {fmtCompact(u?.tokens || 0)} tok · ${Number(u?.cost || 0).toFixed(4)}</span>
                      </div>
                      <div className="mt-2">{renderQuota(k)}</div>
                      <div className="mt-1 text-xs text-text-muted">
                        Last used {k.lastUsedAt ? fmtAgo(k.lastUsedAt) : "never"}{k.lastIp ? <span className="font-mono"> · {k.lastIp}</span> : null}
                      </div>
                      {expanded ? <div className="mt-3">{renderKeyDetail(k, u)}</div> : null}
                      <div className="mt-3">{renderKeyActions(k)}</div>
                    </li>
                  );
                })}
              </ul>
              {/* Desktop: table, expandable detail row per key. */}
              <div className="hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead>
                  <tr className="border-b border-border-subtle text-xs uppercase tracking-wide text-text-muted">
                    <th className="py-2 pr-2">Key</th>
                    <th className="py-2 pr-2">Usage ({keyPeriod})</th>
                    <th className="py-2 pr-2">Last used / IP</th>
                    <th className="py-2 pr-2">Policy</th>
                    <th className="py-2 pr-2">Status</th>
                    <th className="py-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {keys.map((k) => {
                    const u = keyUsage(k);
                    const expanded = expandedKeyId === k.id;
                    const flag = keySpamFlag(u);
                    return (
                      <Fragment key={k.id}>
                      <tr className="border-b border-border-subtle/50">
                        <td className="max-w-[180px] py-2 pr-2">
                          <button type="button" aria-expanded={expanded}
                            onClick={() => setExpandedKeyId(expanded ? null : k.id)}
                            className="flex min-h-11 min-w-0 items-center gap-1.5 text-left font-medium text-text-main">
                            <span className={`material-symbols-outlined shrink-0 text-[18px] text-text-muted transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden="true">expand_more</span>
                            <span className="min-w-0">
                              <span className="block break-words">{k.name || k.id}</span>
                              <span className="block font-mono text-[11px] font-normal text-text-muted">{k.keyMasked || k.last4 || "-"}</span>
                            </span>
                          </button>
                        </td>
                        <td className="min-w-[170px] py-2 pr-2">
                          <div className="text-xs text-text-main">{Number(u?.requests || 0).toLocaleString()} req · {Number(u?.errors || 0).toLocaleString()} err · {Number(u?.rate429 || 0).toLocaleString()} 429</div>
                          <div className="mb-1 text-xs text-text-muted">{fmtCompact(u?.tokens || 0)} tok · ${Number(u?.cost || 0).toFixed(4)}</div>
                          {renderQuota(k)}
                        </td>
                        <td className="py-2 pr-2 text-xs text-text-muted">{k.lastUsedAt ? fmtAgo(k.lastUsedAt) : "Never"}<div className="font-mono">{k.lastIp || "-"}</div></td>
                        <td className="py-2 pr-2 text-xs text-text-muted">
                          {k.dailyCapUsd ? <div>Cap ${Number(k.dailySpentUsd || 0).toFixed(2)}/${Number(k.dailyCapUsd).toFixed(2)}</div> : null}
                          {k.limits ? <div>{[k.limits.rpm && `${k.limits.rpm} rpm`, k.limits.tpm && `${k.limits.tpm} tpm`, k.limits.rpd && `${k.limits.rpd} rpd`].filter(Boolean).join(" · ") || "Limits set"}</div> : null}
                          {k.expiresAt ? <div>Expires {new Date(k.expiresAt).toLocaleDateString()}</div> : null}
                          {k.ipPolicy?.allowed?.length ? <div>Only {k.ipPolicy.allowed.length} IP(s)</div> : null}
                          {k.ipPolicy?.blocked?.length ? <div>{k.ipPolicy.blocked.length} IP(s) blocked</div> : null}
                          {!k.dailyCapUsd && !k.limits && !k.expiresAt && !k.ipPolicy ? "-" : null}
                        </td>
                        <td className="py-2 pr-2">
                          <div className="flex flex-col items-start gap-1">
                            {k.isActive === false ? <Badge>Paused</Badge> : <Badge variant="success">Active</Badge>}
                            {flag.label === "Suspicious" ? <Badge variant="warning" size="sm">Suspicious</Badge> : null}
                          </div>
                        </td>
                        <td className="py-2">{renderKeyActions(k)}</td>
                      </tr>
                      {expanded ? (
                        <tr key={`${k.id}-detail`} className="border-b border-border-subtle/50">
                          <td colSpan={6} className="py-2">{renderKeyDetail(k, u)}</td>
                        </tr>
                      ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}
        </Card>
        </section>
      )}

      {activeTab === "traffic" && (
        <section role="tabpanel" id="admin-panel-traffic" aria-labelledby="admin-tab-traffic" className="flex min-w-0 flex-col gap-4">
          <SpamRankingClient refreshNonce={trafficRefreshNonce} />
        </section>
      )}

      {activeTab === "security" && (
        <section role="tabpanel" id="admin-panel-security" aria-labelledby="admin-tab-security" className="flex min-w-0 flex-col gap-4">
        <Card title="Security center" subtitle="Encryption, lockouts, sessions." icon="shield">
          <div className="grid gap-3 lg:grid-cols-3">
            <div className="rounded-xl bg-bg p-4">
              <div className="flex items-center gap-2">
                <StatusDot ok={!!enc?.configured} />
                <h4 className="font-semibold text-text-main">Encryption</h4>
                <Badge>{enc?.configured ? "Key set" : "Key NOT set"}</Badge>
              </div>
              <p className="mt-2 text-2xl font-bold text-text-main">
                {enc?.configured ? `${enc.encrypted} encrypted` : "Plaintext"}
              </p>
              <p className="text-xs text-text-muted">
                {enc?.configured ? `${enc.plaintext} plaintext across ${enc.connections} connection(s).` : "Set PRO_CREDENTIAL_KEY, restart, then migrate."}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={recheckSecurity} loading={busy === "sec-refresh"}>Re-check</Button>
                <Link href="/dashboard/profile"><Button variant="outline" size="sm">Encryption settings</Button></Link>
              </div>
            </div>

            <div className="rounded-xl bg-bg p-4">
              <div className="flex items-center gap-2">
                <StatusDot ok={locked.length === 0} />
                <h4 className="font-semibold text-text-main">Lockouts</h4>
                <Badge>{locked.length === 0 ? "None locked" : `${locked.length} locked`}</Badge>
              </div>
              {loading && !security ? (
                <p className="mt-2 text-sm text-text-muted">Loading…</p>
              ) : (security?.lockouts || []).length === 0 ? (
                <p className="mt-2 text-sm text-text-muted">No failed-login lockouts recorded.</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {(security.lockouts || []).slice(0, 8).map((l) => (
                    <li key={l.ip} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="break-all font-mono text-xs text-text-main">{l.ip}</span>
                      <span className="text-text-muted">{l.locked ? `locked, ${fmtUntil(l.lockUntil)} left` : `not locked, ${l.fails} fail(s)`}, level {l.lockLevel}</span>
                      {l.locked && (
                        <Button variant="secondary" size="xs" loading={busy === `unlock-${l.ip}`} onClick={() => unlockIp(l.ip)}>Unlock</Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-xl bg-bg p-4">
              <div className="flex items-center gap-2">
                <StatusDot ok />
                <h4 className="font-semibold text-text-main">Sessions</h4>
                <Badge>Epoch {security?.sessions?.tokenVersion ?? "?"}</Badge>
              </div>
              <p className="mt-2 text-sm text-text-muted">
                {security?.sessions?.currentTokenIssuedAt ? `This session started ${fmtAgo(security.sessions.currentTokenIssuedAt)}, expires ${fmtTime(security.sessions.currentTokenExpiresAt)}.` : "Stateless JWTs, one shared epoch."}
              </p>
              <div className="mt-3">
                <Button
                  variant="danger" size="sm" icon="logout"
                  loading={busy === "revoke"}
                  onClick={() => setPending({ id: "revoke-sessions", title: "Revoke all other sessions?", message: "This invalidates every dashboard session except yours. Any other browser or device is logged out immediately. Your own session is re-issued, so you stay logged in." })}
                >
                  Revoke other sessions
                </Button>
              </div>
            </div>
          </div>

        </Card>
        </section>
      )}

      {activeTab === "clean" && (
        <section role="tabpanel" id="admin-panel-clean" aria-labelledby="admin-tab-clean" className="flex min-w-0 flex-col gap-4">
        <Card title="Maintenance" subtitle="Each action asks first." icon="build">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {MAINTENANCE_ACTIONS.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setPending({ id: a.id, title: a.confirmTitle, message: a.confirmMessage })}
                className={`flex min-w-0 items-center gap-2 rounded-xl bg-bg px-3 py-3 text-left transition-colors hover:bg-surface-2 ${a.danger ? "border border-red-500/30" : ""}`}
              >
                <span className={`material-symbols-outlined shrink-0 text-[20px] ${a.danger ? "text-red-500" : "text-text-muted"}`}>{a.icon}</span>
                <span className="min-w-0 break-words text-sm font-semibold text-text-main">{a.title}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPending({ id: "restart", title: "Restart the app?", message: "This restarts 9router-pro via PM2. In-flight requests are dropped. The app should come back within seconds and this page will poll until the new BUILD_ID answers. Do not restart during a deploy." })}
              className="flex min-w-0 items-center gap-2 rounded-xl border border-red-500/30 bg-bg px-3 py-3 text-left transition-colors hover:bg-surface-2"
            >
              <span className="material-symbols-outlined shrink-0 text-[20px] text-red-500">restart_alt</span>
              <span className="min-w-0 break-words text-sm font-semibold text-text-main">Restart the app</span>
            </button>
          </div>
          {restartState?.phase ? (
            <p className="mt-3 text-sm text-text-muted">Restart: {restartLabel}{restartState?.buildId ? `, BUILD_ID ${restartState.buildId}` : ""}.</p>
          ) : null}
        </Card>
        </section>
      )}

      <ConfirmModal
        isOpen={!!pending}
        onClose={() => { setPending(null); }}
        onConfirm={() => {
          if (!pending) return;
          if (pending.id === "revoke-sessions") { revokeSessions(); return; }
          if (pending.id === "restart") { doRestart(); return; }
          runMaintenance(pending.id);
        }}
        title={pending?.title || "Confirm"}
        message={pending?.message || ""}
        confirmText="Confirm"
        loading={!!busy}
      />
      <ConfirmModal
        isOpen={!!pendingKey}
        onClose={() => setPendingKey(null)}
        onConfirm={() => { if (pendingKey) keyAction(pendingKey.key, pendingKey.kind); }}
        title={pendingKey?.title || "Confirm"}
        message={pendingKey?.message || ""}
        confirmText="Confirm"
        loading={!!busy}
      />
    </div>
  );
}
