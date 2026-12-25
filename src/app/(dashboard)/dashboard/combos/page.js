"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import Link from "next/link";
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { restrictToVerticalAxis, restrictToParentElement } from "@dnd-kit/modifiers";
import { Card, Button, Modal, Input, CardSkeleton, ModelSelectModal, ConfirmModal, CapacityBadges, Select, Toggle, Badge, SmartPolicyModal } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useNotificationStore } from "@/store/notificationStore";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import { aggregateComboCapabilities } from "open-sse/providers/capabilities.js";
import { nodePrefixById, displayBacking } from "@/shared/utils/friendlyBacking";
import { resolveProviderId, AI_PROVIDERS } from "@/shared/constants/providers";

// Validate combo name: only a-z, A-Z, 0-9, -, _
const VALID_NAME_REGEX = /^[a-zA-Z0-9_.\-]+$/;

// Capacity adapter: global fallback pools of models per input-modality capability.
// A request needing a capability the target model/combo lacks switches straight
// to the first enabled model here instead of erroring or dropping the data.
const CAPACITY_ADAPTER_CAPS = [
  { key: "vision", label: "Vision", icon: "visibility", desc: "images (png, jpg, webp, …)" },
  // pdf, videoInput temporarily hidden — no translator support yet for those blocks.
  { key: "audioInput", label: "Audio", icon: "graphic_eq", desc: "audio input" },
];
const DEFAULT_FALLBACK_MODEL = "oc/mimo-v2.6-flash-free";
const EMPTY_CAP_ENTRY = { enabled: true, roundRobin: false, models: [] };
const EMPTY_CAPACITY_ADAPTER = {
  vision: { ...EMPTY_CAP_ENTRY },
  pdf: { ...EMPTY_CAP_ENTRY },
  audioInput: { ...EMPTY_CAP_ENTRY },
  videoInput: { ...EMPTY_CAP_ENTRY },
};
const upgradeLegacyModel = (m) => (m === "oc/mimo-v2.5-free" ? DEFAULT_FALLBACK_MODEL : m);

// Backward-compat: legacy stored form was an array of {model, enabled}.
function normalizeCapEntry(entry) {
  if (Array.isArray(entry)) {
    return { enabled: true, roundRobin: false, models: entry.map((e) => upgradeLegacyModel(e?.model || e)).filter(Boolean) };
  }
  if (entry && typeof entry === "object") {
    return {
      enabled: entry.enabled !== false,
      roundRobin: !!entry.roundRobin,
      models: Array.isArray(entry.models) ? entry.models.map(upgradeLegacyModel).filter(Boolean) : [],
    };
  }
  return { ...EMPTY_CAP_ENTRY };
}

const STRATEGY_OPTIONS = [
  { value: "fallback", label: "Fallback — try in order" },
  { value: "round-robin", label: "Round Robin — rotate" },
  { value: "smart", label: "Smart Router — System One" },
  { value: "fusion", label: "Fusion — panel + judge" },
  { value: "capacity", label: "Capacity — most healthy accounts first" },
  { value: "pro", label: "9Router Pro - Sticky Last Active Instant Failover" },
];

function getPolicyBadgeLabel(strategy = {}) {
  const policy = strategy.smartPolicy || (strategy.sessionSticky === false ? "per-turn" : "smart");
  if (policy === "strict") return "Strict Lock";
  if (policy === "per-turn") return "Per-Turn";
  if (policy === "custom") {
    const raw = strategy.confidenceThreshold;
    const pct = Math.round((raw || 0.8) * (raw && raw <= 1 ? 100 : 1));
    return `Custom (≥${pct || 80}%)`;
  }
  return "Smart (≥80%)";
}

export default function CombosPage() {
  const [combos, setCombos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingCombo, setEditingCombo] = useState(null);
  const [activeProviders, setActiveProviders] = useState([]);
  const [providerNodes, setProviderNodes] = useState([]);
  const [comboStrategies, setComboStrategies] = useState({});
  const [comboMemberPins, setComboMemberPins] = useState({});
  const [capacityAdapter, setCapacityAdapter] = useState(EMPTY_CAPACITY_ADAPTER);
  const { getCaps } = useModelCaps();
  const [confirmState, setConfirmState] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [showStrategyInfo, setShowStrategyInfo] = useState(false);
  const [adapterSaveState, setAdapterSaveState] = useState("idle");
  const adapterSaveRef = useRef({ busy: false, pending: null });
  const [searchQuery, setSearchQuery] = useState("");
  const { copied, copy } = useCopyToClipboard();

  // Client-side combo export (G22) from already-fetched state — no new API route.
  const downloadCombosJson = () => {
    const blob = new Blob([JSON.stringify(combos, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "9router-combos.json";
    a.click();
    URL.revokeObjectURL(url);
  };
  const notify = useNotificationStore();
  useEffect(() => {
    fetchData();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Friendly prefixes for custom-provider member labels (display only).
  useEffect(() => {
    fetch("/api/provider-nodes")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setProviderNodes(data?.nodes || []))
      .catch(() => {});
  }, []);
  const prefixById = useMemo(() => nodePrefixById(providerNodes), [providerNodes]);

  // O(1) connected-provider lookup for card status: the raw .some() scan
  // over 4000+ connections ran on every card on every render (including
  // each search keystroke). Same filter semantics, memoized on the list.
  const activeProviderIds = useMemo(
    () => new Set((activeProviders || []).filter((c) => c.isActive !== false).map((c) => c.provider)),
    [activeProviders]
  );

  // Drop stale selection when the combo list changes (delete / refresh).
  useEffect(() => {
    const alive = new Set(combos.map((c) => c.id));
    setSelectedIds((prev) => prev.filter((id) => alive.has(id)));
  }, [combos]);

  const selectedCombos = combos.filter((c) => selectedIds.includes(c.id));
  const someSelected = selectedIds.length > 0;

  // Case-insensitive search over the combo name and its model ids, so both
  // "deepseek" and "deepseek-v4.1-flash" find the right rows.
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredCombos = normalizedQuery
    ? combos.filter((c) => {
        if (String(c.name || "").toLowerCase().includes(normalizedQuery)) return true;
        return (c.models || []).some((m) => String(m).toLowerCase().includes(normalizedQuery));
      })
    : combos;

  // Select-all follows the search: with a query active it must only reach the
  // rows on screen, otherwise the bulk Delete would take out hidden combos.
  const allSelected = filteredCombos.length > 0 && filteredCombos.every((c) => selectedIds.includes(c.id));

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    ));
  };

  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? [] : filteredCombos.map((c) => c.id));
  };

  const clearSelection = () => setSelectedIds([]);

  const fetchData = async () => {
    try {
      const [combosRes, providersRes, settingsRes] = await Promise.all([
        fetch("/api/combos"),
        fetch("/api/providers?lite=1"),
        fetch("/api/settings"),
      ]);
      const combosData = await combosRes.json();
      const providersData = await providersRes.json();
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};

      // Only LLM combos here - webSearch/webFetch combos belong to media-providers/web
      if (combosRes.ok) setCombos((combosData.combos || []).filter(c => !c.kind || c.kind === "llm"));
      if (providersRes.ok) {
        setActiveProviders((providersData.connections || []).filter((c) => c.isActive !== false));
      }
      setComboStrategies(settingsData.comboStrategies || {});
      setComboMemberPins(settingsData.comboMemberPins || {});
      const rawAdapter = settingsData.capacityAdapter || {};
      const normalized = {};
      for (const cap of CAPACITY_ADAPTER_CAPS) {
        normalized[cap.key] = normalizeCapEntry(rawAdapter[cap.key]);
      }
      setCapacityAdapter(normalized);
    } catch (error) {
      console.log("Error fetching data:", error);
    } finally {
      setLoading(false);
    }
  };

  // Saves are serialized through a queue so rapid edits can't land out of
  // order; the latest state always wins, and failures surface as a toast
  // instead of silently diverging from the server.
  const handleSetCapacityAdapter = (next) => {
    setCapacityAdapter(next);
    const ref = adapterSaveRef.current;
    ref.pending = next;
    if (ref.busy) return;
    ref.busy = true;
    (async () => {
      while (ref.pending) {
        const payload = ref.pending;
        ref.pending = null;
        setAdapterSaveState("saving");
        try {
          const res = await fetch("/api/settings", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ capacityAdapter: payload }),
          });
          if (!res.ok) throw new Error("save failed");
          setAdapterSaveState("saved");
        } catch (error) {
          console.log("Error updating capacity adapter:", error);
          setAdapterSaveState("error");
          notify.error("Failed to save Vision Adapter settings");
        }
      }
      ref.busy = false;
    })();
  };

  const handleCreate = async (data) => {
    try {
      const res = await fetch("/api/combos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (res.ok) {
        await fetchData();
        setShowCreateModal(false);
      } else {
        const err = await res.json();
        notify.error(err.error || "Failed to create combo");
      }
    } catch (error) {
      console.log("Error creating combo:", error);
      notify.error("Failed to create combo");
    }
  };

  const handleUpdate = async (id, data) => {
    try {
      const res = await fetch(`/api/combos/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (res.ok) {
        // Renaming a combo migrates its pins and its strategy to the new
        // name (both are keyed by combo name); otherwise they would
        // orphan. Pins of members no longer in the combo are pruned on
        // the same save.
        const oldName = editingCombo?.name;
        let pinsAfter = comboMemberPins;
        if (oldName && data.name && data.name !== oldName && pinsAfter[oldName]) {
          pinsAfter = { ...pinsAfter };
          pinsAfter[data.name] = pinsAfter[oldName];
          delete pinsAfter[oldName];
        }
        if (data.name && pinsAfter[data.name]) {
          const kept = {};
          for (const m of data.models || []) if (pinsAfter[data.name][m]) kept[m] = pinsAfter[data.name][m];
          if (Object.keys(kept).length !== Object.keys(pinsAfter[data.name]).length) {
            pinsAfter = { ...pinsAfter, [data.name]: kept };
          }
        }
        if (pinsAfter !== comboMemberPins) await persistComboMemberPins(pinsAfter);
        // Strategies are keyed by combo name too: rename the entry with
        // the combo, or the renamed combo silently falls back to default
        // and the old entry orphans in settings forever (opt20 M1).
        let strategiesAfter = comboStrategies;
        if (oldName && data.name && data.name !== oldName && strategiesAfter[oldName]) {
          strategiesAfter = { ...strategiesAfter };
          strategiesAfter[data.name] = strategiesAfter[oldName];
          delete strategiesAfter[oldName];
        }
        if (strategiesAfter !== comboStrategies) await persistComboStrategies(strategiesAfter);
        await fetchData();
        setEditingCombo(null);
      } else {
        const err = await res.json();
        notify.error(err.error || "Failed to update combo");
      }
    } catch (error) {
      console.log("Error updating combo:", error);
      notify.error("Failed to update combo");
    }
  };

  const pruneStrategiesForNames = (names, base = comboStrategies) => {
    const updated = { ...base };
    for (const name of names) delete updated[name];
    return updated;
  };

  // A strategy entry is worth keeping iff it carries a meaningful value:
  // any non-empty key counts, except fallbackStrategy === "fallback"
  // (the default). Keeps judge/tuning/policy entries when the strategy
  // is switched back to fallback (opt20 M2).
  const hasMeaningfulStrategy = (entry) => Object.entries(entry || {}).some(([key, value]) => {
    if (value == null || value === "") return false;
    if (key === "fallbackStrategy" && value === "fallback") return false;
    return true;
  });

  const persistComboStrategies = async (updated) => {
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comboStrategies: updated }),
    });
    if (!res.ok) throw new Error("Failed to save combo strategy");
    setComboStrategies(updated);
  };

  // Per-member account pins (P3-28): { [comboName]: { [member]: { id, label } } }
  const persistComboMemberPins = async (updated) => {
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comboMemberPins: updated }),
    });
    if (!res.ok) throw new Error("Failed to save combo member pins");
    setComboMemberPins(updated);
  };
  const prunePinsForNames = (names, base = comboMemberPins) => {
    const updated = { ...base };
    for (const name of names) delete updated[name];
    return updated;
  };

  const handleDelete = async (id) => {
    const combo = combos.find((c) => c.id === id);
    // Delete-impact preview (opt20 m6): count live references to the
    // combo name (restricted keys, model aliases) so a referenced combo
    // is never deleted blind. Best-effort: plain prompt on any failure.
    let message = combo ? `Delete combo "${combo.name}"?` : "Delete this combo?";
    if (combo) {
      try {
        const refRes = await fetch(`/api/combos/${id}/references`);
        if (refRes.ok) {
          const { references } = await refRes.json();
          const parts = [];
          if (references?.keys?.length) parts.push(`${references.keys.length} key${references.keys.length === 1 ? "" : "s"} (${references.keys.join(", ")})`);
          if (references?.aliases?.length) parts.push(`${references.aliases.length} alias${references.aliases.length === 1 ? "" : "es"} (${references.aliases.join(", ")})`);
          if (parts.length) message += ` Referenced by: ${parts.join("; ")}.`;
        }
      } catch { /* plain prompt on preview failure */ }
    }
    setConfirmState({
      title: "Delete Combo",
      message,
      onConfirm: async () => {
        setConfirmState((prev) => prev ? { ...prev, loading: true } : null);
        try {
          const res = await fetch(`/api/combos/${id}`, { method: "DELETE" });
          if (res.ok) {
            if (combo?.name) {
              await persistComboStrategies(pruneStrategiesForNames([combo.name]));
              await persistComboMemberPins(prunePinsForNames([combo.name]));
            }
            setCombos((prev) => prev.filter((c) => c.id !== id));
            setSelectedIds((prev) => prev.filter((x) => x !== id));
            setConfirmState(null);
          } else {
            const err = await res.json().catch(() => ({}));
            notify.error(err.error || "Failed to delete combo");
            setConfirmState((prev) => prev ? { ...prev, loading: false } : null);
          }
        } catch (error) {
          console.log("Error deleting combo:", error);
          notify.error("Failed to delete combo");
          setConfirmState((prev) => prev ? { ...prev, loading: false } : null);
        }
      }
    });
  };

  const handleBulkDelete = () => {
    if (selectedCombos.length === 0) return;
    const count = selectedCombos.length;
    setConfirmState({
      title: "Delete Selected Combos",
      message: `Delete ${count} selected combo${count === 1 ? "" : "s"}? This cannot be undone.`,
      confirmText: "Delete",
      variant: "danger",
      onConfirm: async () => {
        setConfirmState((prev) => prev ? { ...prev, loading: true } : null);
        setBulkBusy(true);
        try {
          const ids = selectedCombos.map((c) => c.id);
          const names = selectedCombos.map((c) => c.name);
          const results = await Promise.all(
            ids.map((id) => fetch(`/api/combos/${id}`, { method: "DELETE" }))
          );
          // Only the combos that actually deleted lose their config and
          // leave the list; failures stay (refetch = server truth) and
          // are named, instead of vanishing with their config (opt20 M3).
          const succeededNames = names.filter((_, i) => results[i]?.ok);
          const failedNames = names.filter((_, i) => !results[i]?.ok);
          await persistComboStrategies(pruneStrategiesForNames(succeededNames));
          await persistComboMemberPins(prunePinsForNames(succeededNames));
          await fetchData();
          clearSelection();
          setConfirmState(null);
          if (failedNames.length > 0) notify.error(`Failed to delete: ${failedNames.join(", ")}`);
        } catch (error) {
          console.log("Error bulk deleting combos:", error);
          notify.error("Failed to delete selected combos");
          setConfirmState((prev) => prev ? { ...prev, loading: false } : null);
        } finally {
          setBulkBusy(false);
        }
      },
    });
  };

  // Merge a per-combo strategy patch into settings.comboStrategies. An
  // entry is dropped only when it carries no meaningful value (default
  // fallback with no extras); judge/tuning/policy extras keep it.
  const handleSetComboStrategy = async (comboName, patch) => {
    try {
      const updated = { ...comboStrategies };
      const next = { ...(updated[comboName] || {}), ...patch };
      // Prune to keep settings clean: default fallback with no extras = no entry.
      if (!hasMeaningfulStrategy(next)) {
        delete updated[comboName];
      } else {
        updated[comboName] = next;
      }

      await persistComboStrategies(updated);
    } catch (error) {
      console.log("Error updating combo strategy:", error);
      notify.error("Failed to update combo strategy");
    }
  };

  const handleBulkSetStrategy = async (strategy) => {
    if (selectedCombos.length === 0 || !strategy) return;
    setBulkBusy(true);
    try {
      const updated = { ...comboStrategies };
      for (const combo of selectedCombos) {
        const next = {
          ...(updated[combo.name] || {}),
          fallbackStrategy: strategy,
        };
        // Same rule as single set: switching to fallback keeps extras
        // (judge/tuning/policy); only a meaningless entry is dropped.
        if (!hasMeaningfulStrategy(next)) {
          delete updated[combo.name];
        } else {
          updated[combo.name] = next;
        }
      }
      await persistComboStrategies(updated);
    } catch (error) {
      console.log("Error bulk updating combo strategy:", error);
      notify.error("Failed to update strategy for selected combos");
    } finally {
      setBulkBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm text-text-muted mt-1">
            Group models under one name, then pick a strategy per combo.
          </p>
          <button
            type="button"
            onClick={() => setShowStrategyInfo((v) => !v)}
            className="mt-1.5 inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline"
            aria-expanded={showStrategyInfo}
          >
            <span
              className="material-symbols-outlined text-[15px] transition-transform"
              style={{ transform: showStrategyInfo ? "rotate(180deg)" : "none" }}
            >
              expand_more
            </span>
            How strategies work
          </button>
          {showStrategyInfo && (
            <>
              <ul className="text-sm text-text-muted mt-2 flex flex-col gap-1">
                <li><span className="font-medium text-text-main">Fallback</span> — tries models in order (next on failure)</li>
                <li><span className="font-medium text-text-main">Round Robin</span> — rotates models across requests to spread load</li>
                <li><span className="font-medium text-text-main">Smart Router</span> — queries a System One decision model to pick the optimal model before generation; supports Smart Switch (adaptive hysteresis), Strict Lock (1 task = 1 session, +0ms latency), and Per-Turn modes to maximize prompt-cache retention</li>
                <li><span className="font-medium text-text-main">Fusion</span> — queries all models in parallel, then a judge synthesizes one answer. Best quality, but costs the most: every request bills all panel models + the judge (N+1 calls)</li>
              </ul>
            </>
          )}
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-stretch">
          <div className="relative w-full sm:w-64">
            <span className="material-symbols-outlined pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-text-muted">
              search
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search combos…"
              aria-label="Search combos"
              className="w-full rounded-[10px] border border-transparent bg-surface-2 py-2 pl-10 pr-9 text-sm text-text-main transition-all duration-150 ease-out placeholder-text-muted/70 focus:border-brand-500/40 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-text-muted transition-colors hover:text-text-main"
              >
                <span className="material-symbols-outlined text-[16px]">close</span>
              </button>
            )}
          </div>
          <Button variant="outline" onClick={downloadCombosJson} disabled={combos.length === 0} className="w-full sm:w-auto whitespace-nowrap">
            Export JSON
          </Button>
          <Button icon="add" onClick={() => setShowCreateModal(true)} className="w-full sm:w-auto whitespace-nowrap">
            Create Combo
          </Button>
        </div>
      </div>

      {/* Combos List */}
      {combos.length === 0 ? (
        <Card>
          <div className="text-center py-12">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary/10 text-primary mb-4">
              <span className="material-symbols-outlined text-[32px]">layers</span>
            </div>
            <p className="text-text-main font-medium mb-1">No combos yet</p>
            <p className="text-sm text-text-muted mb-4">Create model combos with fallback support</p>
            <Button icon="add" onClick={() => setShowCreateModal(true)} className="w-full sm:w-auto">
              Create Combo
            </Button>
          </div>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Selection toolbar */}
          <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-black/5 bg-black/[0.015] px-3 py-2 dark:border-white/5 dark:bg-white/[0.02] sm:flex-row sm:items-center sm:justify-between">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-text-muted hover:text-primary select-none">
              <input
                type="checkbox"
                checked={allSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someSelected && !allSelected;
                }}
                onChange={toggleSelectAll}
                className="h-3.5 w-3.5 rounded border-gray-300 text-primary focus:ring-primary"
              />
              <span>
                {someSelected
                  ? `${selectedIds.length} selected`
                  : `Select all (${filteredCombos.length})`}
              </span>
            </label>

            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {normalizedQuery && (
                <span className="text-xs text-text-muted">
                  {filteredCombos.length} of {combos.length} shown
                </span>
              )}
              {someSelected && (
                <>
                  <div className="w-full min-w-[160px] sm:w-[200px]">
                    <Select
                      options={STRATEGY_OPTIONS}
                      value=""
                      placeholder="Set strategy…"
                      disabled={bulkBusy}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v) handleBulkSetStrategy(v);
                      }}
                      selectClassName="py-1.5 text-xs"
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="danger"
                    icon="delete"
                    disabled={bulkBusy}
                    loading={bulkBusy}
                    onClick={handleBulkDelete}
                    className="whitespace-nowrap"
                  >
                    Delete ({selectedIds.length})
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={clearSelection}
                    disabled={bulkBusy}
                  >
                    Clear
                  </Button>
                </>
              )}
            </div>
          </div>

          {filteredCombos.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-8 text-center">
              <span className="material-symbols-outlined mb-2 text-[32px] text-text-muted">
                search_off
              </span>
              <p className="text-sm text-text-muted">
                No combos match your search
              </p>
            </div>
          ) : (
          <div className="flex flex-col gap-3">
            {(() => {
              const comboByName = Object.fromEntries(combos.map((c) => [c.name, c.models]));
              if (filteredCombos.length === 0) {
                return (
                  <Card>
                    <div className="text-center py-10">
                      <p className="text-text-main font-medium mb-1">No combos match “{searchQuery.trim()}”</p>
                      <p className="text-sm text-text-muted mb-4">Try a shorter query, or clear the search to see all {combos.length} combos.</p>
                      <Button variant="secondary" onClick={() => setSearchQuery("")}>
                        Clear search
                      </Button>
                    </div>
                  </Card>
                );
              }
              return filteredCombos.map((combo) => (
                <ComboCard
                  key={combo.id}
                  combo={combo}
                  getCaps={getCaps}
                  comboByName={comboByName}
                  activeProviders={activeProviders}
                  activeProviderIds={activeProviderIds}
                  prefixById={prefixById}
                  copied={copied}
                  onCopy={copy}
                  onEdit={() => setEditingCombo(combo)}
                  onDelete={() => handleDelete(combo.id)}
                  strategy={comboStrategies[combo.name] || {}}
                  onSetStrategy={(patch) => handleSetComboStrategy(combo.name, patch)}
                  selected={selectedIds.includes(combo.id)}
                  onToggleSelect={() => toggleSelect(combo.id)}
                />
              ));
            })()}
          </div>
          )}
        </div>
      )}

      {/* Capacity Adapter */}
      <CapacityAdapterSection
        capacityAdapter={capacityAdapter}
        onChange={handleSetCapacityAdapter}
        activeProviders={activeProviders}
        getCaps={getCaps}
        saveState={adapterSaveState}
      />

      {/* Create Modal - Use key to force remount and reset state */}
      {showCreateModal && (
        <ComboFormModal
          key="create"
          isOpen={showCreateModal}
          onClose={() => setShowCreateModal(false)}
          onSave={handleCreate}
          activeProviders={activeProviders}
          prefixById={prefixById}
        />
      )}

      {editingCombo && (
        <ComboFormModal
          key={editingCombo.id}
          isOpen={!!editingCombo}
          combo={editingCombo}
          onClose={() => setEditingCombo(null)}
          onSave={(data) => handleUpdate(editingCombo.id, data)}
          activeProviders={activeProviders}
          prefixById={prefixById}
          pins={comboMemberPins[editingCombo.name] || {}}
          onPinChange={(member, pin) => {
            const next = { ...comboMemberPins };
            const comboPins = { ...(next[editingCombo.name] || {}) };
            if (pin) comboPins[member] = pin;
            else delete comboPins[member];
            next[editingCombo.name] = comboPins;
            persistComboMemberPins(next);
          }}
        />
      )}

      {/* Confirm (delete / generate presets) */}
      <ConfirmModal
        isOpen={!!confirmState}
        onClose={() => !confirmState?.loading && setConfirmState(null)}
        onConfirm={confirmState?.onConfirm}
        title={confirmState?.title || "Confirm"}
        message={confirmState?.message}
        confirmText={confirmState?.confirmText || "Confirm"}
        variant={confirmState?.variant || "danger"}
        loading={!!confirmState?.loading}
      />
    </div>
  );
}

const fmtK = (n) => {
  if (!n) return "?";
  if (n >= 1000000) {
    const m = n / 1000000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(n / 1000)}k`;
};

function getRouterModelStatus(routerModel, activeProviderIds) {
  const effectiveModel = (typeof routerModel === "string" && routerModel.trim())
    ? routerModel.trim()
    : "oc/jev-1.13-free";
  const slashIdx = effectiveModel.indexOf("/");
  const prefix = slashIdx !== -1 ? effectiveModel.slice(0, slashIdx) : effectiveModel;
  const providerId = resolveProviderId(prefix);
  const providerDef = AI_PROVIDERS[providerId];
  const isNoAuth = !!providerDef?.noAuth;

  if (isNoAuth) {
    return { ready: true, label: "Ready (Free)", providerId };
  }

  const isConnected = activeProviderIds?.has(providerId);
  if (isConnected) {
    return { ready: true, label: "Connected", providerId };
  }

  return { ready: false, label: "Not configured", providerId };
}

function ComboCard({ combo, getCaps, comboByName = {}, activeProviders = [], activeProviderIds = new Set(), prefixById = {}, copied, onCopy, onEdit, onDelete, strategy = {}, onSetStrategy, selected = false, onToggleSelect }) {
  const [showJudgeSelect, setShowJudgeSelect] = useState(false);
  const [showAllModels, setShowAllModels] = useState(false);
  const visibleModels = showAllModels ? combo.models : combo.models.slice(0, 3);
  const [showRouterSelect, setShowRouterSelect] = useState(false);
  const [showPolicyModal, setShowPolicyModal] = useState(false);
  const current = strategy.fallbackStrategy || "fallback";
  const judge = strategy.judgeModel || "";
  const routerModel = strategy.routerModel || "";
  const isFusion = current === "fusion";
  const isSmart = current === "smart";
  // The synced catalog is server-only, so resolving here would fall back to the
  // generic patterns and under-report the limits. getCaps carries the server's
  // answer for /api/models.
  const comboCaps = aggregateComboCapabilities(combo.models, comboByName, getCaps);

  return (
    <Card padding="sm" className={`group ${selected ? "ring-1 ring-primary/40 bg-primary/[0.03]" : ""}`}>
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
          <label className="flex shrink-0 items-center pt-1 sm:pt-0 cursor-pointer" title="Select combo">
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              onClick={(e) => e.stopPropagation()}
              className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
              aria-label={`Select ${combo.name}`}
            />
          </label>
          <div className="size-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-primary text-[18px]">layers</span>
          </div>
          <div className="min-w-0 flex-1">
            <code className="block truncate font-mono text-sm font-medium">{combo.name}</code>
            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1">
              {combo.models.length === 0 ? (
                <span className="text-xs text-text-muted italic">No models</span>
              ) : (
                visibleModels.map((model, index) => (
                  <code key={index} className="inline-flex items-center gap-1 rounded bg-black/5 px-1.5 py-0.5 font-mono text-xs text-text-muted dark:bg-white/5">
                    <span>{displayBacking(model, prefixById)}</span>
                    <CapacityBadges caps={
                      comboByName[model]
                        ? aggregateComboCapabilities(comboByName[model], comboByName, getCaps)
                        : getCaps?.(model)
                    } />
                  </code>
                ))
              )}
              {combo.models.length > 3 && (
                <button
                  type="button"
                  onClick={() => setShowAllModels((v) => !v)}
                  className="cursor-pointer text-[10px] font-medium text-primary hover:underline"
                >
                  {showAllModels ? "Show less" : `+${combo.models.length - 3} more`}
                </button>
              )}
              {/* Combo prompt (issue #2): one prompt for every member */}
              {combo.prompt && (
                <span title={combo.prompt.mode === "chat" ? "Combo prompt: chat script — fires for every member" : `Combo prompt (${combo.prompt.position || "append"}${combo.prompt.enabled === false ? ", disabled" : ""}) — fires for every member`}>
                  <Badge variant="primary" size="sm" icon="chat">Prompt</Badge>
                </span>
              )}
            </div>
            {comboCaps && (
              <div className="mt-1 flex items-center gap-2 text-[10px] text-text-muted">
                <span>ctx {fmtK(comboCaps.contextWindow)}</span>
                <span className="opacity-40">·</span>
                <span>max {fmtK(comboCaps.maxOutput)}</span>
              </div>
            )}
            {/* Fusion: judge picker (Auto = first model) */}
            {isFusion && (
              <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-text-muted">Judge</span>
                <button
                  onClick={() => setShowJudgeSelect(true)}
                  className="inline-flex max-w-full items-center gap-1 rounded border border-dashed border-primary/40 px-1.5 py-0.5 font-mono text-[11px] text-primary hover:border-primary hover:bg-primary/5 transition-colors"
                  title="Pick the model that fuses panel answers"
                >
                  <span className="material-symbols-outlined text-[13px]">gavel</span>
                  <span className="truncate">{judge ? displayBacking(judge, prefixById) : `Auto — ${displayBacking(combo.models[0], prefixById) || "first model"}`}</span>
                </button>
                {judge && (
                  <button
                    onClick={() => onSetStrategy({ judgeModel: "" })}
                    className="p-0.5 rounded text-text-muted hover:text-red-500 hover:bg-red-500/10 transition-colors"
                    title="Reset judge to Auto"
                  >
                    <span className="material-symbols-outlined text-[13px]">close</span>
                  </button>
                )}
              </div>
            )}
            {/* Smart: System One router picker and policy modal trigger */}
            {isSmart && (() => {
              const routerStatus = getRouterModelStatus(routerModel, activeProviderIds);
              const policyLabel = getPolicyBadgeLabel(strategy);
              return (
                <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-text-muted">Router</span>
                  <button
                    onClick={() => setShowRouterSelect(true)}
                    className="inline-flex max-w-full items-center gap-1 rounded border border-dashed border-primary/40 px-1.5 py-0.5 font-mono text-[11px] text-primary hover:border-primary hover:bg-primary/5 transition-colors"
                    title="Pick the System One model that decides model routing"
                  >
                    <span className="material-symbols-outlined text-[13px]">psychology</span>
                    <span className="truncate">{routerModel || "Auto — oc/jev-1.13-free"}</span>
                  </button>
                  {routerStatus.ready ? (
                    <Badge variant="success" size="sm" dot>{routerStatus.label}</Badge>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <Badge variant="error" size="sm" dot>{routerStatus.label}</Badge>
                      <Link
                        href={`/dashboard/media-providers/systemone/${routerStatus.providerId}`}
                        className="text-[10px] text-primary hover:underline font-medium"
                        title="Configure in Media Providers"
                      >
                        Configure
                      </Link>
                    </span>
                  )}
                  <button
                    onClick={() => setShowPolicyModal(true)}
                    className="inline-flex items-center gap-1 rounded border border-border/70 bg-black/[0.02] dark:bg-white/[0.02] px-2 py-0.5 text-[11px] text-text-main hover:border-primary/50 hover:bg-primary/5 transition-colors"
                    title="Configure routing policy and prompt cache retention"
                  >
                    <span className="material-symbols-outlined text-[13px] text-text-muted">tune</span>
                    <span className="font-medium">{policyLabel}</span>
                  </button>
                  {routerModel && (
                    <button
                      onClick={() => onSetStrategy({ routerModel: "" })}
                      className="p-0.5 rounded text-text-muted hover:text-red-500 hover:bg-red-500/10 transition-colors"
                      title="Reset router to Auto"
                    >
                      <span className="material-symbols-outlined text-[13px]">close</span>
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        </div>

        {/* Actions */}
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center sm:gap-3 sm:shrink-0">
          {/* Strategy selector — always visible */}
          <div className="w-full sm:w-[200px]">
            <Select
              options={STRATEGY_OPTIONS}
              value={current}
              onChange={(e) => onSetStrategy({ fallbackStrategy: e.target.value })}
              selectClassName="py-1.5 text-xs"
            />
          </div>

          <div className="grid grid-cols-3 gap-1 sm:flex">
            <button
              onClick={(e) => { e.stopPropagation(); onCopy(combo.name, `combo-${combo.id}`); }}
              className="flex flex-col items-center rounded px-2 py-1 text-text-muted transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
              title="Copy combo name"
            >
              <span className="material-symbols-outlined text-[18px]">
                {copied === `combo-${combo.id}` ? "check" : "content_copy"}
              </span>
              <span className="text-[10px] leading-tight">Copy</span>
            </button>
            <button
              onClick={onEdit}
              className="flex flex-col items-center rounded px-2 py-1 text-text-muted transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
              title="Edit"
            >
              <span className="material-symbols-outlined text-[18px]">edit</span>
              <span className="text-[10px] leading-tight">Edit</span>
            </button>
            <button
              onClick={onDelete}
              className="flex flex-col items-center rounded px-2 py-1 text-red-500 transition-colors hover:bg-red-500/10"
              title="Delete"
            >
              <span className="material-symbols-outlined text-[18px]">delete</span>
              <span className="text-[10px] leading-tight">Delete</span>
            </button>
          </div>
        </div>
      </div>

      {/* Judge model picker (single-select; combo members make natural judges too) */}
      {showJudgeSelect && (
        <ModelSelectModal
          isOpen={showJudgeSelect}
          onClose={() => setShowJudgeSelect(false)}
          onSelect={(m) => { onSetStrategy({ judgeModel: m?.value || "" }); setShowJudgeSelect(false); }}
          activeProviders={activeProviders}
          title="Select Judge Model"
          addedModelValues={judge ? [judge] : []}
          closeOnSelect={true}
        />
      )}

      {/* System One Router model picker (single-select from systemone kind) */}
      {showRouterSelect && (
        <ModelSelectModal
          isOpen={showRouterSelect}
          onClose={() => setShowRouterSelect(false)}
          onSelect={(m) => { onSetStrategy({ routerModel: m?.value || "" }); setShowRouterSelect(false); }}
          activeProviders={activeProviders}
          title="Select System One Router Model"
          kindFilter="systemone"
          addedModelValues={routerModel ? [routerModel] : []}
          closeOnSelect={true}
        />
      )}

      {/* Smart Router Policy Settings Modal */}
      {showPolicyModal && (
        <SmartPolicyModal
          isOpen={showPolicyModal}
          onClose={() => setShowPolicyModal(false)}
          comboName={combo.name}
          currentPolicy={strategy.smartPolicy || (strategy.sessionSticky === false ? "per-turn" : "smart")}
          currentThreshold={strategy.confidenceThreshold ?? 80}
          onSave={onSetStrategy}
        />
      )}
    </Card>
  );
}

function CapacityAdapterSection({ capacityAdapter, onChange, activeProviders, getCaps, saveState = "idle" }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold sm:text-xl">Vision Adapter</h2>
          <p className="mt-0.5 text-sm text-text-muted">
            Your model can&apos;t read image/audio? Auto-switches to a model in the pool below.
          </p>
        </div>
        {saveState !== "idle" && (
          <span
            className={`shrink-0 text-xs ${saveState === "error" ? "text-red-500" : "text-text-muted"}`}
          >
            {saveState === "saving"
              ? "Saving…"
              : saveState === "saved"
                ? "Saved"
                : "Save failed"}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-4">
        {CAPACITY_ADAPTER_CAPS.map((cap) => (
          <CapacityAdapterCap
            key={cap.key}
            cap={cap}
            entry={capacityAdapter[cap.key] || EMPTY_CAP_ENTRY}
            onChange={(entry) => onChange({ ...capacityAdapter, [cap.key]: entry })}
            activeProviders={activeProviders}
            getCaps={getCaps}
          />
        ))}
      </div>
    </div>
  );
}

function CapacityAdapterCap({ cap, entry, onChange, activeProviders, getCaps }) {
  const [showModelSelect, setShowModelSelect] = useState(false);
  const { enabled, roundRobin, models } = entry;

  const patch = (p) => onChange({ ...entry, ...p });

  const handleAdd = (model) => {
    const value = model?.value || model?.name || model;
    if (!value || models.includes(value)) return;
    patch({ models: [...models, value] });
  };

  // The pool may be emptied for real: the runtime substitutes
  // DEFAULT_FALLBACK_MODEL for an enabled-but-empty pool (see
  // open-sse/services/capacityAdapter.js), which the empty state explains.
  const handleDeselect = (model) => {
    const value = model?.value || model?.name || model;
    patch({ models: models.filter((m) => m !== value) });
  };

  const handleRemove = (index) => {
    patch({ models: models.filter((_, i) => i !== index) });
  };

  const handleMove = (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= models.length) return;
    const next = [...models];
    [next[index], next[target]] = [next[target], next[index]];
    patch({ models: next });
  };

  return (
    <Card padding="sm" className={`group ${!enabled ? "opacity-50" : ""}`}>
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* Master toggle + icon + label */}
        <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
          <Toggle
            checked={enabled}
            onChange={(v) => patch({ enabled: v })}
            aria-label={`Enable ${cap.label} adapter`}
          />
          <div className="size-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-primary text-[18px]">{cap.icon}</span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <code className="font-mono text-sm font-medium">{cap.label}</code>
              <span className="text-[10px] text-text-muted">— {cap.desc}</span>
            </div>
          </div>
        </div>

        {/* Actions: Round-robin toggle + Add Model */}
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center sm:gap-3 sm:shrink-0">
          <label className="flex items-center gap-1.5 text-xs text-text-muted cursor-pointer select-none">
            <Toggle
              checked={roundRobin}
              onChange={(v) => patch({ roundRobin: v })}
              disabled={!enabled}
              aria-label={`Round-robin ${cap.label} adapter`}
            />
            <span>Round</span>
          </label>
          <Button
            icon="add"
            variant="ghost"
            size="sm"
            onClick={() => setShowModelSelect(true)}
            disabled={!enabled}
            title={`Add ${cap.label} model`}
          >
            Add Model
          </Button>
        </div>
      </div>

      {/* Model pool list/table */}
      {models.length === 0 ? (
        <div className="mt-3 py-2 text-center text-xs text-text-muted italic">
          No models in pool (will fallback to {DEFAULT_FALLBACK_MODEL})
        </div>
      ) : (
        <div className="mt-3 overflow-hidden rounded-lg border border-border/50">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border/40 bg-black/[0.02] text-text-muted dark:bg-white/[0.02]">
                <th className="w-12 px-3 py-1.5 font-medium text-center">#</th>
                <th className="px-3 py-1.5 font-medium">Model</th>
                <th className="w-24 px-3 py-1.5 font-medium text-center">Order</th>
                <th className="w-12 px-3 py-1.5 font-medium text-right"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/30 font-mono">
              {models.map((model, index) => (
                <tr key={`${model}-${index}`} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors">
                  <td className="px-3 py-2 text-center text-text-muted text-[11px] font-sans">
                    #{index + 1}
                  </td>
                  <td className="px-3 py-2 text-text-main">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="truncate">{model}</span>
                      <CapacityBadges caps={getCaps?.(model)} />
                      {getCaps?.(model)?.[cap.key] !== true && (
                        <span
                          className="rounded bg-amber-500/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-600 dark:text-amber-400"
                          title={`Not detected as ${cap.label}-capable. It will still be tried — you put it in this pool.`}
                        >
                          not detected {cap.label} · still tried
                        </span>
                      )}
                      {model === DEFAULT_FALLBACK_MODEL && (
                        <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                          free default
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-center">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleMove(index, -1)}
                        disabled={!enabled || index === 0}
                        className={`p-2 rounded transition-colors ${
                          !enabled || index === 0
                            ? "text-text-muted/20 cursor-not-allowed"
                            : "text-text-muted hover:text-primary hover:bg-black/5 dark:hover:bg-white/5"
                        }`}
                        title="Move up"
                      >
                        <span className="material-symbols-outlined text-[16px] leading-none">arrow_upward</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMove(index, 1)}
                        disabled={!enabled || index === models.length - 1}
                        className={`p-2 rounded transition-colors ${
                          !enabled || index === models.length - 1
                            ? "text-text-muted/20 cursor-not-allowed"
                            : "text-text-muted hover:text-primary hover:bg-black/5 dark:hover:bg-white/5"
                        }`}
                        title="Move down"
                      >
                        <span className="material-symbols-outlined text-[16px] leading-none">arrow_downward</span>
                      </button>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleRemove(index)}
                      disabled={!enabled}
                      className={`p-2 rounded transition-colors ${
                        !enabled
                          ? "text-text-muted/20 cursor-not-allowed"
                          : "text-text-muted hover:text-red-500 hover:bg-red-500/10"
                      }`}
                      title="Remove model"
                    >
                      <span className="material-symbols-outlined text-[16px] leading-none">close</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showModelSelect && (
        <ModelSelectModal
          isOpen={showModelSelect}
          onClose={() => setShowModelSelect(false)}
          onSelect={handleAdd}
          onDeselect={handleDeselect}
          activeProviders={activeProviders}
          title={`Add ${cap.label} Model`}
          addedModelValues={models}
          capFilter={cap.key}
          closeOnSelect={false}
        />
      )}
    </Card>
  );
}

function ModelItem({ id, index, model, prefixById = {}, isFirst, isLast, onEdit, onMoveUp, onMoveDown, onRemove, pinLabel = null, onPin = null }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({ id });
  const style = {
    transform: CSS.Transform.toString(transform),
    // no transition — prevents the CSS settle animation fighting React's re-render on drop
    opacity: isDragging ? 0.4 : 1,
    zIndex: isDragging ? 999 : undefined,
  };
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(model);
  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== model) onEdit(trimmed);
    else setDraft(model);
    setEditing(false);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") commit();
    if (e.key === "Escape") { e.stopPropagation(); setDraft(model); setEditing(false); }
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 bg-black/[0.02] hover:bg-black/[0.04] dark:bg-white/[0.02] dark:hover:bg-white/[0.04] transition-colors ${isDragging ? "shadow-md ring-1 ring-primary/30" : ""}`}
    >
      {/* Drag handle */}
      <button
        {...attributes}
        {...listeners}
        type="button"
        className="cursor-grab touch-none p-1.5 rounded text-text-muted hover:text-primary active:cursor-grabbing shrink-0"
        title="Drag to reorder"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="9" cy="4" r="2"/><circle cx="15" cy="4" r="2"/>
          <circle cx="9" cy="12" r="2"/><circle cx="15" cy="12" r="2"/>
          <circle cx="9" cy="20" r="2"/><circle cx="15" cy="20" r="2"/>
        </svg>
      </button>

      {/* Index badge */}
      <span className="text-[10px] font-medium text-text-muted w-3 text-center shrink-0">{index + 1}</span>

      {/* Inline editable model value */}
      {editing ? (
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={handleKeyDown}
          className="min-w-0 flex-1 rounded border border-primary/40 bg-white px-1.5 py-0.5 font-mono text-xs text-text-main outline-none dark:bg-black/20"
        />
      ) : (
        <div
          className="min-w-0 flex-1 cursor-text truncate rounded px-1.5 py-0.5 font-mono text-xs text-text-main hover:bg-black/5 dark:hover:bg-white/5"
          onClick={() => setEditing(true)}
          title="Click to edit"
        >
          {displayBacking(model, prefixById)}
        </div>
      )}

      {/* Priority arrows */}
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          onClick={onMoveUp}
          disabled={isFirst}
          className={`p-1.5 rounded ${isFirst ? "text-text-muted/20 cursor-not-allowed" : "text-text-muted hover:text-primary hover:bg-black/5 dark:hover:bg-white/5"}`}
          title="Move up"
        >
          <span className="material-symbols-outlined text-[16px] leading-none">arrow_upward</span>
        </button>
        <button
          onClick={onMoveDown}
          disabled={isLast}
          className={`p-1.5 rounded ${isLast ? "text-text-muted/20 cursor-not-allowed" : "text-text-muted hover:text-primary hover:bg-black/5 dark:hover:bg-white/5"}`}
          title="Move down"
        >
          <span className="material-symbols-outlined text-[16px] leading-none">arrow_downward</span>
        </button>
      </div>

      {/* Account pin (P3-28): only for provider/model members; variants
          carry bare names and resolve via their backing model, so they
          cannot be pinned here. */}
      {onPin && model.includes("/") && (
        <button
          onClick={onPin}
          className={`p-1.5 rounded shrink-0 ${pinLabel ? "text-primary" : "text-text-muted hover:text-primary hover:bg-black/5 dark:hover:bg-white/5"}`}
          title={pinLabel ? `Pinned to ${pinLabel} — click to change` : "Pin to a specific account (falls back to normal selection when unavailable)"}
        >
          <span className={`material-symbols-outlined text-[12px] ${pinLabel ? "fill-1" : ""}`}>push_pin</span>
        </button>
      )}

      {/* Remove */}
      <button
        onClick={onRemove}
        className="p-1.5 hover:bg-red-500/10 rounded text-text-muted hover:text-red-500 transition-all"
        title="Remove"
      >
        <span className="material-symbols-outlined text-[16px] leading-none">close</span>
      </button>
    </div>
  );
}

// Account pin picker (P3-28): picks one connection for a combo member.
// The pin is advisory — an unavailable pinned connection falls back to
// normal selection at request time (preferredConnectionId semantics).
function PinPickerModal({ member, currentPin, onPick, onClose, prefixById = {} }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const providerId = resolveProviderId(member.split("/")[0]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ provider: providerId, pageSize: "20" });
        if (query.trim()) params.set("search", query.trim());
        const res = await fetch(`/api/providers?${params}`);
        const data = await res.json().catch(() => ({}));
        if (!cancelled) setResults(data.connections || []);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [providerId, query]);

  return (
    <Modal isOpen onClose={onClose} title={`Pin account for ${displayBacking(member, prefixById)}`}>
      <div className="flex flex-col gap-3">
        <Input
          placeholder="Search by name or email…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {loading ? (
          <p className="text-xs text-text-muted text-center py-4">Loading…</p>
        ) : results.length === 0 ? (
          <p className="text-xs text-text-muted text-center py-4">No connections found for this provider.</p>
        ) : (
          <div className="flex max-h-[40vh] flex-col gap-1 overflow-y-auto">
            {results.map((c) => {
              const label = c.name || c.email || `…${String(c.id).slice(-6)}`;
              const isCurrent = currentPin?.id === c.id;
              return (
                <button
                  key={c.id}
                  onClick={() => onPick({ id: c.id, label })}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors ${isCurrent ? "border-primary/50 bg-primary/5" : "border-black/10 hover:border-primary/50 dark:border-white/10"}`}
                >
                  <span className="min-w-0 truncate">{label}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {c.isActive === false && <Badge variant="warning" size="sm">paused</Badge>}
                    {isCurrent && <span className="text-primary font-medium">current</span>}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className="flex gap-2">
          {currentPin && (
            <Button variant="ghost" size="sm" fullWidth onClick={() => onPick(null)}>
              Clear pin
            </Button>
          )}
          <Button variant="ghost" size="sm" fullWidth onClick={onClose}>
            Cancel
          </Button>
        </div>
        <p className="text-[10px] text-text-muted">
          If the pinned account is unavailable, the router falls back to normal selection for that member.
        </p>
      </div>
    </Modal>
  );
}

function ComboFormModal({ isOpen, combo, onClose, onSave, activeProviders, prefixById = {}, kindFilter = null, pins = null, onPinChange = null }) {
  // Initialize state with combo values - key prop on parent handles reset on remount
  const [name, setName] = useState(combo?.name || "");
  const [models, setModels] = useState(combo?.models || []);
  // Combo prompt (issue #2): single-mode only in this form. A stored
  // chat-mode prompt (set via API) is preserved untouched unless the
  // user types a single prompt here, which replaces it.
  const existingPrompt = combo?.prompt && typeof combo.prompt === "object" ? combo.prompt : null;
  const [promptText, setPromptText] = useState(existingPrompt?.mode === "single" ? existingPrompt.content || "" : "");
  const [promptPosition, setPromptPosition] = useState(existingPrompt?.position === "prepend" ? "prepend" : "append");
  // Prompt templates (same library as Prompt Injection): pick one to fill the combo prompt
  const [templates, setTemplates] = useState([]);
  const [showModelSelect, setShowModelSelect] = useState(false);
  const [pinMember, setPinMember] = useState(null);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState("");
  const [modelAliases, setModelAliases] = useState({});

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // Use stable index-based IDs so duplicates and similar names are handled correctly
  const modelItems = models.map((model, i) => ({ uid: `item-${i}`, model }));

  const handleDragEnd = (event) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const oldIndex = modelItems.findIndex((m) => m.uid === active.id);
      const newIndex = modelItems.findIndex((m) => m.uid === over.id);
      if (oldIndex !== -1 && newIndex !== -1) {
        setModels((prev) => arrayMove(prev, oldIndex, newIndex));
      }
    }
  };

  const fetchModalData = async () => {
    try {
      const aliasesRes = await fetch("/api/models/alias");
      if (aliasesRes.ok) {
        const aliasesData = await aliasesRes.json();
        setModelAliases(aliasesData.aliases || {});
      }
    } catch (error) {
      console.error("Error fetching modal data:", error);
    }
    try {
      const injRes = await fetch("/api/prompt-injection");
      if (injRes.ok) {
        const inj = await injRes.json();
        const list = Array.isArray(inj.templates) ? inj.templates : [];
        // Combo prompt is single-mode only: chat-script templates have no content to fill
        setTemplates(list.filter((t) => t.mode !== "chat" && (t.content || "").trim()));
      }
    } catch (error) {
      console.error("Error fetching prompt templates:", error);
    }
  };

  const handleTemplatePick = (e) => {
    const template = templates.find((t) => String(t.id) === e.target.value);
    if (!template) return;
    setPromptText(template.content || "");
    if (template.position === "prepend" || template.position === "append") {
      setPromptPosition(template.position);
    }
  };

  useEffect(() => {
    if (isOpen) fetchModalData();
  }, [isOpen]);

  const validateName = (value) => {
    if (!value.trim()) {
      setNameError("Name is required");
      return false;
    }
    if (!VALID_NAME_REGEX.test(value)) {
      setNameError("Only letters, numbers, -, _ and . allowed");
      return false;
    }
    setNameError("");
    return true;
  };

  const handleNameChange = (e) => {
    const value = e.target.value;
    setName(value);
    if (value) validateName(value);
    else setNameError("");
  };

  const handleAddModel = (model) => {
    if (!models.includes(model.value)) {
      setModels([...models, model.value]);
    }
  };

  const handleDeselectModel = (model) => {
    setModels(models.filter((m) => m !== model.value));
  };

  const handleRemoveModel = (index) => {
    setModels(models.filter((_, i) => i !== index));
  };

  const handleMoveUp = (index) => {
    if (index === 0) return;
    const newModels = [...models];
    [newModels[index - 1], newModels[index]] = [newModels[index], newModels[index - 1]];
    setModels(newModels);
  };

  const handleMoveDown = (index) => {
    if (index === models.length - 1) return;
    const newModels = [...models];
    [newModels[index], newModels[index + 1]] = [newModels[index + 1], newModels[index]];
    setModels(newModels);
  };

  const handleSave = async () => {
    if (!validateName(name)) return;
    setSaving(true);
    // Combo prompt (issue #2): typed text saves as a single prompt
    // (keeping the previous enabled flag when editing a single prompt);
    // clearing a set single prompt sends null; leaving it empty when
    // nothing was set — or when a chat-mode prompt is stored — omits
    // the key so the server keeps the stored prompt untouched.
    const promptPatch = {};
    if (promptText.trim()) {
      promptPatch.prompt = {
        mode: "single",
        content: promptText.trim(),
        turns: [],
        position: promptPosition,
        enabled: existingPrompt?.mode === "single" ? existingPrompt.enabled !== false : true,
      };
    } else if (existingPrompt?.mode === "single" && (existingPrompt.content || "").trim()) {
      promptPatch.prompt = null;
    }
    await onSave({ name: name.trim(), models, ...promptPatch });
    setSaving(false);
  };

  const isEdit = !!combo;

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={isEdit ? "Edit Combo" : "Create Combo"}
      >
        <div className="flex flex-col gap-3">
          {/* Name */}
          <div>
            <Input
              label="Combo Name"
              value={name}
              onChange={handleNameChange}
              placeholder="my-combo"
              error={nameError}
            />
            <p className="text-[10px] text-text-muted mt-0.5">
              Only letters, numbers, -, _ and . allowed
            </p>
          </div>

          {/* Models */}
          <div>
            <label className="text-sm font-medium mb-1.5 block">Models</label>

            {models.length === 0 ? (
              <div className="text-center py-4 border border-dashed border-black/10 dark:border-white/10 rounded-lg bg-black/[0.01] dark:bg-white/[0.01]">
                <span className="material-symbols-outlined text-text-muted text-xl mb-1">layers</span>
                <p className="text-xs text-text-muted">No models added yet</p>
              </div>
            ) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd} modifiers={[restrictToVerticalAxis, restrictToParentElement]}>
              <SortableContext items={modelItems.map((m) => m.uid)} strategy={verticalListSortingStrategy}>
                <div className="flex max-h-[55vh] min-w-0 flex-col gap-1 overflow-y-auto sm:max-h-[350px]">
                  {modelItems.map(({ uid, model }, index) => (
                    <ModelItem
                      key={uid}
                      id={uid}
                      index={index}
                      model={model}
                      prefixById={prefixById}
                      isFirst={index === 0}
                      isLast={index === modelItems.length - 1}
                      onEdit={(newVal) => {
                        const updated = [...models];
                        updated[index] = newVal;
                        setModels(updated);
                      }}
                      onMoveUp={() => handleMoveUp(index)}
                      onMoveDown={() => handleMoveDown(index)}
                      onRemove={() => handleRemoveModel(index)}
                      pinLabel={pins?.[model]?.label || (pins?.[model]?.id ? `…${String(pins[model].id).slice(-6)}` : null)}
                      onPin={onPinChange ? () => setPinMember(model) : null}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
            )}

            {/* Add Model button */}
            <button
              onClick={() => setShowModelSelect(true)}
              className="w-full mt-2 py-2 border border-dashed border-black/10 dark:border-white/10 rounded-lg text-xs text-primary font-medium hover:text-primary hover:border-primary/50 transition-colors flex items-center justify-center gap-1"
            >
              <span className="material-symbols-outlined text-[16px]">add</span>
              Add Model
            </button>
          </div>

          {/* Combo prompt (issue #2): one prompt for every member, fired before each member's own prompt */}
          <div>
            <label className="text-sm font-medium mb-1.5 block">Combo prompt <span className="text-text-muted font-normal">(optional)</span></label>
            {templates.length > 0 && (
              <div className="mb-1.5">
                <Select
                  options={templates.map((t) => ({ value: String(t.id), label: t.name }))}
                  value=""
                  onChange={handleTemplatePick}
                  placeholder="Use a template…"
                  selectClassName="py-1.5 text-xs"
                />
              </div>
            )}
            <textarea
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              rows={4}
              placeholder="System prompt applied to every member of this combo…"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-[13px] leading-relaxed"
            />
            <div className="mt-1.5">
              <Select
                options={[
                  { value: "append", label: "Append — after the system prompt" },
                  { value: "prepend", label: "Prepend — before the system prompt" },
                ]}
                value={promptPosition}
                onChange={(e) => setPromptPosition(e.target.value)}
                selectClassName="py-1.5 text-xs"
              />
            </div>
            {existingPrompt?.mode === "chat" ? (
              <p className="text-[10px] text-text-muted mt-0.5">This combo has a chat-mode prompt (set via API). Saving a single prompt here replaces it; leaving this empty keeps it.</p>
            ) : (
              <p className="text-[10px] text-text-muted mt-0.5">Fires for every member, before each member&apos;s own prompt. Empty = no combo prompt.</p>
            )}
          </div>

          {/* Actions */}
          <div className="flex flex-col gap-2 pt-1 sm:flex-row">
            <Button onClick={onClose} variant="ghost" fullWidth size="sm">
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              fullWidth
              size="sm"
              disabled={!name.trim() || !!nameError || saving}
            >
              {saving ? "Saving..." : isEdit ? "Save" : "Create"}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Model Select Modal */}
      {showModelSelect && (
        <ModelSelectModal
          isOpen={showModelSelect}
          onClose={() => setShowModelSelect(false)}
          onSelect={handleAddModel}
          onDeselect={handleDeselectModel}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title="Add Model to Combo"
          kindFilter={kindFilter}
          addedModelValues={models}
          closeOnSelect={false}
        />
      )}

      {/* Account Pin Picker */}
      {pinMember && onPinChange && (
        <PinPickerModal
          member={pinMember}
          currentPin={pins?.[pinMember] || null}
          prefixById={prefixById}
          onPick={(pin) => {
            onPinChange(pinMember, pin);
            setPinMember(null);
          }}
          onClose={() => setPinMember(null)}
        />
      )}
    </>
  );
}
