"use client";

// Per-API-key controls on the Endpoint page, kept behind a compact summary
// row so the key list stays scannable: one chip per control (access, token
// quota, rate limits), and a single inset editor panel when expanded.
// - "Restrict access": the key may call only the listed combos/models,
//   picked with the same shared ModelSelectModal the combo editor uses.
// - Token quota: per-key token budget over a rolling window.
// - Key limits: per-key rate caps for reselling (empty field = unlimited).
// opt12: the editor also runs in draft mode inside the unified Edit modal
// (draft=true): every change only updates the parent draft — nothing is
// saved until Save. In immediate mode the callbacks PUT straight away.
import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Toggle, ModelSelectModal } from "@/shared/components";

// 9Router Pro: per-key rate limits (for reselling). Empty field = unlimited.
const LIMIT_FIELDS_UI = [
  { field: "rpm", label: "Requests / min" },
  { field: "tpm", label: "Tokens / min" },
  { field: "rph", label: "Requests / hour" },
  { field: "rpd", label: "Requests / day" },
  { field: "maxConcurrent", label: "Max concurrent" },
];

const fmt = (n) => Number(n || 0).toLocaleString();
// Quota window options (hours). Mirrors keyQuotaRepo QUOTA_WINDOWS — kept
// local because that repo module is server-only.
const QUOTA_WINDOWS = [
  { hours: 0, label: "All time" },
  { hours: 24, label: "24 hours" },
  { hours: 168, label: "7 days" },
  { hours: 720, label: "30 days" },
];

function limitsSummary(limits) {
  if (!limits) return null;
  const parts = [];
  if (limits.rpm) parts.push(`${limits.rpm}/min`);
  if (limits.tpm) parts.push(`${fmt(limits.tpm)} tok/min`);
  if (limits.rph) parts.push(`${fmt(limits.rph)}/hour`);
  if (limits.rpd) parts.push(`${fmt(limits.rpd)}/day`);
  if (limits.maxConcurrent) parts.push(`${limits.maxConcurrent} concurrent`);
  if (!parts.length) return null;
  return parts.join(" · ") + (limits.scope === "ip" ? " · per IP" : "");
}

function GroupLabel({ children, right, optional = false }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
        {children}
        {optional && (
          <span className="ml-1.5 text-[10px] font-medium tracking-wider text-text-subtle">Optional</span>
        )}
      </span>
      {right}
    </div>
  );
}

GroupLabel.propTypes = { children: PropTypes.node, right: PropTypes.node, optional: PropTypes.bool };

// Limit scope: one shared budget for the whole key ("Semua"), or each
// client IP gets its own budget ("Per IP") — for a key shared with a
// group. Segmented control + one-line hint, readable at a glance.
export function LimitScopePicker({ scope, onChange }) {
  const options = [
    { value: "key", label: "Semua (per key)", hint: "Satu jatah untuk semua." },
    { value: "ip", label: "Per IP", hint: "Jatah sendiri per IP." },
  ];
  const active = options.find((o) => o.value === scope) || options[0];
  return (
    <div>
      <div className="grid grid-cols-2 gap-1 rounded-[10px] border border-border-subtle bg-black/[0.03] p-1 dark:bg-white/[0.03]" role="radiogroup" aria-label="Limit berlaku untuk">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active.value === o.value}
            onClick={() => onChange(o.value)}
            className={`rounded-[7px] px-2 py-1.5 text-xs font-medium transition-colors ${active.value === o.value ? "bg-primary text-white shadow-sm" : "text-text-muted hover:text-text-main"}`}
          >
            {o.label}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[11px] text-text-muted">{active.hint}</p>
    </div>
  );
}

LimitScopePicker.propTypes = { scope: PropTypes.string, onChange: PropTypes.func.isRequired };

function Chip({ icon, children, tone = "muted" }) {
  const tones = {
    muted: "border-border-subtle text-text-muted",
    active: "border-primary/30 bg-primary/5 text-text-main",
    danger: "border-red-500/30 bg-red-500/5 text-red-500",
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] leading-4 ${tones[tone]}`}>
      <span className="material-symbols-outlined leading-none" style={{ fontSize: "12px" }}>{icon}</span>
      <span className="whitespace-nowrap">{children}</span>
    </span>
  );
}

Chip.propTypes = { icon: PropTypes.string, children: PropTypes.node, tone: PropTypes.string };

// opt12: the informative chips alone, reused by the key card now that the
// expandable panel lives only inside the unified Edit modal.
export function KeyAccessSummary({ apiKey }) {
  const access = { restricted: !!apiKey.access?.restricted, allow: Array.isArray(apiKey.access?.allow) ? apiKey.access.allow : [] };
  const quota = apiKey.quota || null;
  const quotaUsed = apiKey.quotaUsed || 0;
  const limits = apiKey.limits || null;
  const quotaOver = !!quota?.enabled && quotaUsed >= quota.limit;
  const limitsText = limitsSummary(limits);
  // Only active policies get a chip; nothing set = one quiet chip.
  if (!access.restricted && !quota?.enabled && !limitsText && !apiKey.foldEnabled && !apiKey.modelQuotas?.length) {
    return <Chip icon="lock_open">All models · No limits</Chip>;
  }
  return (
    <>
      {access.restricted && (
        <Chip icon="lock" tone="active">{`${access.allow.length} allowed`}</Chip>
      )}
      {!!quota?.enabled && (
        <Chip icon="data_usage" tone={quotaOver ? "danger" : "active"}>
          {`${fmt(quotaUsed)} / ${fmt(quota.limit)} tokens`}
        </Chip>
      )}
      {limitsText && <Chip icon="speed" tone="active">{limitsText}</Chip>}
      {!!apiKey.modelQuotas?.length && <Chip icon="model_training" tone="active">{`${apiKey.modelQuotas.length} model limit`}</Chip>}
      {!!apiKey.foldEnabled && <Chip icon="compress" tone="active">Fold on</Chip>}
    </>
  );
}

KeyAccessSummary.propTypes = {
  apiKey: PropTypes.shape({
    foldEnabled: PropTypes.bool,
    modelQuotas: PropTypes.arrayOf(PropTypes.object),
    access: PropTypes.shape({ restricted: PropTypes.bool, allow: PropTypes.arrayOf(PropTypes.string) }),
    quota: PropTypes.shape({ enabled: PropTypes.bool, limit: PropTypes.number, windowHours: PropTypes.number, costLimit: PropTypes.number, resetAt: PropTypes.string, absolute: PropTypes.bool }),
    quotaUsed: PropTypes.number,
    limits: PropTypes.shape({
      scope: PropTypes.string, rpm: PropTypes.number, tpm: PropTypes.number, rph: PropTypes.number,
      rpd: PropTypes.number, maxConcurrent: PropTypes.number,
    }),
  }).isRequired,
};


// Per-model limits: one row per model pattern, token limit and/or RPM,
// e.g. gemini 1M token + 10 rpm, savant 500k token. Bare word = substring
// match; provider/model = exact.
export function ModelQuotaRows({ value, onChange }) {
  const rows = Array.isArray(value) ? value : [];
  const update = (i, patch) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  // Auto-detect picker: the same ModelSelectModal the combo editor uses,
  // so every connected/auto-detected model (Kryzen's 4 included) is one
  // tap away instead of typing provider/model by hand. Manual typing
  // stays for bare patterns like "gemini"/"savant". Picking adds a row
  // (or fills the row the picker was opened from); unpicking removes it.
  const [picker, setPicker] = useState(null); // null | { row: number | null }
  const [activeProviders, setActiveProviders] = useState([]);
  const [modelAliases, setModelAliases] = useState({});
  const openPicker = async (row) => {
    setPicker({ row });
    try {
      const [providersRes, aliasRes] = await Promise.all([fetch("/api/providers?lite=1"), fetch("/api/models/alias")]);
      if (providersRes.ok) setActiveProviders((await providersRes.json()).connections || []);
      if (aliasRes.ok) setModelAliases((await aliasRes.json()).aliases || {});
    } catch (error) {
      console.log("Error loading picker data:", error);
    }
  };
  const pickModel = (model) => {
    const picked = String(model?.value || "").trim();
    if (!picked) return;
    if (picker?.row != null && rows[picker.row]) {
      update(picker.row, { model: picked });
      setPicker(null);
      return;
    }
    if (rows.some((r) => String(r.model || "").toLowerCase() === picked.toLowerCase())) return;
    onChange([...rows, { model: picked, limit: "", rpm: "", windowHours: 24 }]);
  };
  const unpickModel = (model) => {
    const picked = String(model?.value || "").toLowerCase();
    onChange(rows.filter((r) => String(r.model || "").toLowerCase() !== picked));
  };
  return (
    <div>
      {rows.length > 0 && (
        <div className="mt-2 flex items-center gap-2 text-[11px] text-text-muted">
          <span className="min-w-0 flex-1">model</span>
          <span className="w-28 sm:w-32">token</span>
          <span className="w-20">rpm</span>
        </div>
      )}
      {rows.map((row, i) => (
        <div key={i} className="mt-2 flex flex-wrap items-center gap-2">
          <span className="relative min-w-0 flex-1">
            <input className="w-full rounded-lg border border-border bg-bg py-1.5 pl-2.5 pr-8 font-mono text-xs text-text-main outline-none focus:border-brand-500" value={row.model || ""} placeholder="gemini / savant / provider/model" onChange={(e) => update(i, { model: e.target.value })} />
            <button type="button" aria-label="Pilih model terdeteksi" title="Pilih model terdeteksi" className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-text-muted hover:text-primary" onClick={() => openPicker(i)}>
              <span className="material-symbols-outlined block leading-none" style={{ fontSize: "16px" }}>search</span>
            </button>
          </span>
          <input type="number" min="1" aria-label="Limit token" title="Limit token" className="w-28 rounded-lg border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-text-main outline-none focus:border-brand-500 sm:w-32" value={row.limit ?? ""} placeholder="token" onChange={(e) => update(i, { limit: e.target.value === "" ? "" : Number(e.target.value) })} />
          <input type="number" min="1" aria-label="Limit RPM" title="Limit RPM (request per menit)" className="w-20 rounded-lg border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-text-main outline-none focus:border-brand-500" value={row.rpm ?? ""} placeholder="rpm" onChange={(e) => update(i, { rpm: e.target.value === "" ? "" : Number(e.target.value) })} />
          <select className="rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-main outline-none focus:border-brand-500" value={row.windowHours ?? 24} onChange={(e) => update(i, { windowHours: Number(e.target.value) })}>
            {QUOTA_WINDOWS.map((w) => <option key={w.hours} value={w.hours}>{w.label}</option>)}
          </select>
          {!!row.limit && row.used !== undefined && <span className="text-[11px] tabular-nums text-text-muted">{fmt(row.used)} used</span>}
          {!!row.rpm && row.rpmUsed !== undefined && <span className="text-[11px] tabular-nums text-text-muted">{fmt(row.rpmUsed)}/min</span>}
          <button type="button" aria-label="Hapus limit model" className="rounded-md border border-border px-2 py-1 text-xs text-text-muted hover:text-red-500" onClick={() => onChange(rows.filter((_, j) => j !== i))}>Hapus</button>
        </div>
      ))}
      <span className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" className="rounded-full border border-dashed border-black/15 px-2.5 py-1 text-xs font-medium text-primary dark:border-white/15" onClick={() => openPicker(null)}>+ Pilih model (auto-detect)</button>
        <button type="button" className="rounded-full border border-dashed border-black/15 px-2.5 py-1 text-xs font-medium text-text-muted dark:border-white/15" onClick={() => onChange([...rows, { model: "", limit: "", rpm: "", windowHours: 24 }])}>+ Tambah manual</button>
      </span>
      <p className="mt-1.5 text-[11px] text-text-muted">Pilih model yang terdeteksi, atau ketik pola manual. Contoh: gemini 1000000 token · 10 rpm. Isi token, rpm, atau dua-duanya. Kata polos cocok di nama model.</p>
      {picker && (
        <ModelSelectModal
          isOpen
          onClose={() => setPicker(null)}
          onSelect={pickModel}
          onDeselect={unpickModel}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title="Pilih model untuk limit"
          addedModelValues={rows.map((r) => r.model).filter(Boolean)}
          closeOnSelect={picker.row != null}
        />
      )}
    </div>
  );
}
ModelQuotaRows.propTypes = { value: PropTypes.arrayOf(PropTypes.object), onChange: PropTypes.func.isRequired };

export default function KeyAccessControls({ apiKey, onChange, onRequestRestrict, onQuotaChange, onLimitsChange, onExpiryChange, draft = false, onDraftChange }) {
  const access = { restricted: !!apiKey.access?.restricted, allow: Array.isArray(apiKey.access?.allow) ? apiKey.access.allow : [] };
  const quota = apiKey.quota || null;
  const quotaUsed = apiKey.quotaUsed || 0;
  const limits = apiKey.limits || null;

  // Live usage is read-only display: it starts from the list snapshot and
  // refreshes from GET /api/keys/[id] while the panel is open. The list GET
  // runs once on page load, so without this the "Live:" line froze at
  // page-load values even while the key was serving traffic.
  const [liveUsage, setLiveUsage] = useState(apiKey.limitsUsage || null);
  // All state above the effects: the live-usage effect reads `open` in its
  // dependency array, and deps are evaluated during render — declaring `open`
  // below the effect threw "Cannot access 'open' before initialization" on
  // every Edit-modal open and crashed the whole page (TDZ bug).
  const [open, setOpen] = useState(false);
  const [limitDraft, setLimitDraft] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  // PATCH-ABCE: pending reset — the Reset button only marks the counter
  // as 0 in the display (and puts resetAt in the draft); the real value
  // is sent on Save (draft) or PUT (immediate) so it can be cancelled.
  // Clears when a different key is shown.
  const [pendingReset, setPendingReset] = useState(false);
  useEffect(() => { setPendingReset(false); }, [apiKey.id]);
  const [activeProviders, setActiveProviders] = useState([]);
  const [modelAliases, setModelAliases] = useState({});
  useEffect(() => {
    setLiveUsage(apiKey.limitsUsage || null);
  }, [apiKey.limitsUsage]);
  useEffect(() => {
    if (!open && !draft) return undefined;
    let cancelled = false;
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/keys/${apiKey.id}`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (data?.key?.limitsUsage) setLiveUsage(data.key.limitsUsage);
      } catch {
        // Keep the last value; the next tick retries.
      }
    };
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open, draft, apiKey.id]);

  // opt12 draft mode: every change only updates the parent draft (nothing
  // is saved until Save). In immediate mode the callbacks PUT straight
  // away, as before.
  const emitAccess = (v) => (draft ? onDraftChange?.({ access: v }) : onChange(v));
  const emitQuota = (v) => (draft ? onDraftChange?.({ quota: v }) : onQuotaChange?.(v));
  const emitLimits = (v) => (draft ? onDraftChange?.({ limits: v }) : onLimitsChange?.(v));
  const emitExpiry = (v) => (draft ? onDraftChange?.({ expiresAt: v }) : onExpiryChange?.(v));
  const emitRestrict = () => (draft
    ? onDraftChange?.({ access: { restricted: true, allow: access.allow || [] } })
    : onRequestRestrict?.());

  const commitLimit = (field, rawValue) => {
    if (!draft && !onLimitsChange) return;
    const v = parseInt(rawValue, 10);
    const next = {
      scope: limits?.scope === "ip" ? "ip" : "key",
      rpm: limits?.rpm ?? null,
      tpm: limits?.tpm ?? null,
      rph: limits?.rph ?? null,
      rpd: limits?.rpd ?? null,
      maxConcurrent: limits?.maxConcurrent ?? null,
    };
    next[field] = Number.isFinite(v) && v > 0 ? v : null;
    emitLimits(next);
  };

  const openPicker = async () => {
    setPickerOpen(true);
    // Same sources the combo editor feeds the picker with.
    try {
      const [providersRes, aliasRes] = await Promise.all([fetch("/api/providers?lite=1"), fetch("/api/models/alias")]);
      if (providersRes.ok) setActiveProviders((await providersRes.json()).connections || []);
      if (aliasRes.ok) setModelAliases((await aliasRes.json()).aliases || {});
    } catch (error) {
      console.log("Error loading picker data:", error);
    }
  };

  const setAllow = (allow) => emitAccess({ restricted: true, allow });
  const add = (model) => {
    const value = model?.value;
    if (value && !access.allow.some((e) => e.toLowerCase() === value.toLowerCase())) setAllow([...access.allow, value]);
  };
  const remove = (value) => setAllow(access.allow.filter((e) => e !== value));

  // Display usage: while a reset is pending the counter reads 0 (the
  // server still holds the old value until Save/PUT lands it).
  const displayUsed = pendingReset ? 0 : quotaUsed;
  const quotaOver = !!quota?.enabled && displayUsed >= quota.limit;
  const limitsText = limitsSummary(limits);

  return (
    <div className="mt-2" data-testid="key-access">
      {/* Summary row — always visible, keeps the key list scannable.
          Hidden in draft mode: the Edit modal shows the editor directly. */}
      {!draft && (
        <div className="flex flex-wrap items-center gap-1.5">
          <KeyAccessSummary apiKey={apiKey} />
          <button
            onClick={() => setOpen(!open)}
            className="ml-1 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/10"
            aria-expanded={open}
          >
            {open ? "Close" : "Settings"}
            <span
              className="material-symbols-outlined leading-none transition-transform"
              style={{ fontSize: "14px", transform: open ? "rotate(180deg)" : undefined }}
            >
              expand_more
            </span>
          </button>
        </div>
      )}

      {(open || draft) && (
        <div className="mt-3 rounded-[14px] border border-border-subtle bg-black/[0.02] p-4 dark:bg-white/[0.02]">
          {/* Access */}
          <GroupLabel
            right={
              <Toggle
                size="sm"
                checked={access.restricted}
                onChange={(checked) => (checked ? emitRestrict() : emitAccess({ restricted: false, allow: access.allow }))}
              />
            }
          >
            Restrict access
          </GroupLabel>
          {access.restricted ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {access.allow.length === 0 && (
                <span className="text-xs text-orange-500">No combos or models allowed — this key can call nothing.</span>
              )}
              {access.allow.map((entry) => (
                <span key={entry} className="flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 py-0.5 pl-2.5 pr-1.5 font-mono text-xs text-text-main">
                  {entry}
                  <button
                    onClick={() => remove(entry)}
                    className="rounded-full p-0.5 text-text-muted transition-colors hover:text-red-500"
                    title={`Remove ${entry}`}
                    aria-label={`Remove ${entry}`}
                  >
                    <span className="material-symbols-outlined block leading-none" style={{ fontSize: "12px" }}>close</span>
                  </button>
                </span>
              ))}
              <button
                onClick={openPicker}
                className="flex items-center gap-0.5 rounded-full border border-dashed border-black/15 px-2.5 py-0.5 text-xs font-medium text-primary transition-colors hover:border-primary/50 dark:border-white/15"
              >
                <span className="material-symbols-outlined leading-none" style={{ fontSize: "14px" }}>add</span>
                Add combo or model
              </button>
            </div>
          ) : null}

          {/* API key token quota (per-key budget — not provider balances) */}
          <div className="mt-4 border-t border-border-subtle pt-4">
            <GroupLabel
              right={
                <Toggle
                  size="sm"
                  checked={!!quota?.enabled}
                  onChange={(checked) => {
                    if (!draft && !onQuotaChange) return;
                    if (checked) {
                      const limit = parseInt(limitDraft, 10) || quota?.limit || 100000;
                      emitQuota({ ...quota, enabled: true, limit, windowHours: 24, absolute: true });
                    } else if (quota) {
                      emitQuota({ ...quota, enabled: false });
                    }
                  }}
                />
              }
            >
              API key token quota
            </GroupLabel>
            {!!quota?.enabled && (
              <div className="mt-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    className="w-32 rounded-lg border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                    defaultValue={quota.limit}
                    placeholder="100000"
                    onBlur={(e) => {
                      const v = parseInt(e.target.value, 10);
                      if (v > 0 && v !== quota.limit) emitQuota({ ...quota, limit: v });
                    }}
                    onChange={(e) => setLimitDraft(e.target.value)}
                  />
                  <span className="text-xs text-text-muted">tokens</span>
                  <select
                    className="rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                    value={quota.windowHours}
                    onChange={(e) => emitQuota({ ...quota, windowHours: Number(e.target.value), absolute: true })}
                  >
                    {QUOTA_WINDOWS.map((w) => (
                      <option key={w.hours} value={w.hours}>{w.label}</option>
                    ))}
                  </select>
                  <span className={`ml-auto text-xs tabular-nums ${quotaOver ? "font-medium text-red-500" : "text-text-muted"}`}>
                    {fmt(displayUsed)} / {fmt(quota.limit)} used
                  </span>
                  <button
                    type="button"
                    title="Reset usage counter to zero (history is kept)"
                    onClick={() => {
                      if (!draft && !onQuotaChange) return;
                      setPendingReset(true);
                      emitQuota({ ...quota, resetAt: new Date().toISOString() });
                    }}
                    className="rounded-md border border-border px-2 py-1 text-[11px] text-text-muted hover:border-brand-500 hover:text-brand-500"
                  >
                    Reset usage
                  </button>
                </div>
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                  <div
                    className={`h-full rounded-full transition-all ${quotaOver ? "bg-red-500" : "bg-brand-500"}`}
                    style={{ width: `${Math.min(100, quota.limit ? (displayUsed / quota.limit) * 100 : 0)}%` }}
                  />
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <span className="text-xs text-text-muted">Max spend $</span>
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    className="w-24 rounded-lg border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                    defaultValue={quota.costLimit ?? ""}
                    placeholder="No cap"
                    onBlur={(e) => {
                      const v = parseFloat(e.target.value);
                      if (e.target.value === "") {
                        if (quota.costLimit !== undefined) emitQuota({ ...quota, costLimit: null });
                      } else if (Number.isFinite(v) && v > 0 && v !== quota.costLimit) {
                        emitQuota({ ...quota, costLimit: v });
                      }
                    }}
                  />
                  <span className="text-xs text-text-muted">USD</span>
                </div>
              </div>
            )}
          </div>

          {/* Per-model limits (token and/or RPM) */}
          <div className="mt-4 border-t border-border-subtle pt-4">
            <GroupLabel optional>Limit per model</GroupLabel>
            <ModelQuotaRows value={apiKey.modelQuotas || []} onChange={(rows) => onDraftChange?.({ modelQuotas: rows.length ? rows : null })} />
          </div>

          {/* Rate limits */}
          <div className="mt-4 border-t border-border-subtle pt-4">
            <GroupLabel
              optional
              right={
                limitsText ? (
                  <button
                    onClick={() => emitLimits(null)}
                    className="text-xs font-normal normal-case tracking-normal text-text-muted transition-colors hover:text-red-500"
                  >
                    Clear all
                  </button>
                ) : null
              }
            >
              Key limits
            </GroupLabel>
            <div className="mt-2.5">
              <LimitScopePicker
                scope={limits?.scope === "ip" ? "ip" : "key"}
                onChange={(scope) => emitLimits({
                  scope,
                  rpm: limits?.rpm ?? null, tpm: limits?.tpm ?? null,
                  rph: limits?.rph ?? null, rpd: limits?.rpd ?? null,
                  maxConcurrent: limits?.maxConcurrent ?? null,
                })}
              />
            </div>
            <div key={JSON.stringify(limits)} className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {LIMIT_FIELDS_UI.map(({ field, label }) => (
                <label key={field} className="block">
                  <span className="mb-1 block text-[11px] text-text-muted">{label}</span>
                  <input
                    type="number"
                    min="1"
                    className="w-full rounded-lg border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                    defaultValue={limits?.[field] ?? ""}
                    placeholder="Unlimited"
                    onBlur={(e) => commitLimit(field, e.target.value)}
                  />
                </label>
              ))}
            </div>
            {!!liveUsage && (
              <p className="mt-2.5 flex items-center gap-1.5 text-[11px] tabular-nums text-text-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Live: {liveUsage.rpmUsed || 0} req/min
                {limits?.tpm ? ` · ${fmt(liveUsage.tpmUsed)} tok/min` : ""}
                {limits?.rph ? ` · ${fmt(liveUsage.rphUsed)} req/hour` : ""}
                {limits?.rpd ? ` · ${fmt(liveUsage.rpdUsed)} req/day` : ""}
                {" · "}{liveUsage.inFlight || 0} in flight
              </p>
            )}
          </div>

          {/* Expiry (P3-26): date-only input; stored as end of that day (UTC) */}
          <div className="mt-4 border-t border-border-subtle pt-4">
            <GroupLabel
              optional
              right={
                apiKey.expiresAt ? (
                  <button
                    onClick={() => emitExpiry(null)}
                    className="text-xs font-normal normal-case tracking-normal text-text-muted transition-colors hover:text-red-500"
                  >
                    Clear
                  </button>
                ) : null
              }
            >
              Expiry
            </GroupLabel>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <input
                type="date"
                className="rounded-lg border border-border bg-bg px-2.5 py-1.5 text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                value={apiKey.expiresAt ? String(apiKey.expiresAt).slice(0, 10) : ""}
                onChange={(e) => {
                  const v = e.target.value;
                  emitExpiry(v ? `${v}T23:59:59.999Z` : null);
                }}
              />
              {apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() <= Date.now() && (
                <span className="text-xs text-red-500">Expired</span>
              )}
            </div>
          </div>
          {/* Fold (unbloat-inspired, opt-in per key, default off) */}
          <div className="mt-4 border-t border-border-subtle pt-4">
            <GroupLabel right={<Toggle size="sm" checked={!!apiKey.foldEnabled} onChange={(checked) => onDraftChange?.({ foldEnabled: checked })} />}>
              Fold — hemat token output gede
            </GroupLabel>
            <p className="mt-1 text-xs text-text-muted">Log/tool di atas 12k jadi ringkasan. Error tetap kelihatan.</p>
          </div>
        </div>
      )}

      {pickerOpen && (
        <ModelSelectModal
          isOpen={pickerOpen}
          onClose={() => setPickerOpen(false)}
          onSelect={add}
          onDeselect={(model) => remove(access.allow.find((e) => e.toLowerCase() === String(model?.value).toLowerCase()))}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title={`Allowed for "${apiKey.name}"`}
          addedModelValues={access.allow}
          closeOnSelect={false}
        />
      )}
    </div>
  );
}

KeyAccessControls.propTypes = {
  apiKey: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string,
    expiresAt: PropTypes.string,
    foldEnabled: PropTypes.bool,
    modelQuotas: PropTypes.arrayOf(PropTypes.object),
    access: PropTypes.shape({ restricted: PropTypes.bool, allow: PropTypes.arrayOf(PropTypes.string) }),
    quota: PropTypes.shape({ enabled: PropTypes.bool, limit: PropTypes.number, windowHours: PropTypes.number, costLimit: PropTypes.number, resetAt: PropTypes.string, absolute: PropTypes.bool }),
    quotaUsed: PropTypes.number,
    limits: PropTypes.shape({
      scope: PropTypes.string, rpm: PropTypes.number, tpm: PropTypes.number, rph: PropTypes.number,
      rpd: PropTypes.number, maxConcurrent: PropTypes.number,
    }),
    limitsUsage: PropTypes.shape({
      rpmUsed: PropTypes.number, rphUsed: PropTypes.number, rpdUsed: PropTypes.number,
      tpmUsed: PropTypes.number, inFlight: PropTypes.number,
    }),
  }).isRequired,
  onChange: PropTypes.func,
  onRequestRestrict: PropTypes.func,
  onQuotaChange: PropTypes.func,
  onLimitsChange: PropTypes.func,
  onExpiryChange: PropTypes.func,
  draft: PropTypes.bool,
  onDraftChange: PropTypes.func,
};
