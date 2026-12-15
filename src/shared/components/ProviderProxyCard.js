// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
"use client";

import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import Card from "./Card";
import Select from "./Select";
import Badge from "./Badge";

const NONE_PROXY_POOL_VALUE = "__none__";
const STRATEGIES = [
  { value: "none", label: "None (single pool)" },
  { value: "round-robin", label: "Round-robin" },
  { value: "random", label: "Random" },
];

export default function ProviderProxyCard({ providerId, variant = "provider", onSaved = null }) {
  const [proxyPools, setProxyPools] = useState([]);
  const [proxyPoolId, setProxyPoolId] = useState(NONE_PROXY_POOL_VALUE);
  const [rotateStrategy, setRotateStrategy] = useState("none");
  const [selectedPoolIds, setSelectedPoolIds] = useState([]);
  const [poolSearch, setPoolSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch("/api/proxy-pools?isActive=true", { cache: "no-store" }).then((r) => r.ok ? r.json() : { proxyPools: [] }),
      fetch("/api/settings", { cache: "no-store" }).then((r) => r.ok ? r.json() : {}),
    ]).then(([poolData, settingsData]) => {
      if (cancelled) return;
      setProxyPools(poolData.proxyPools || []);
      const override = (settingsData.providerStrategies || {})[providerId] || {};
      const savedPool = override.proxyPoolId || NONE_PROXY_POOL_VALUE;
      setProxyPoolId(savedPool);
      // An explicit pool beats rotation on the backend, so a saved combo
      // with both displays the pool as effective and rotation as off;
      // the next save writes the displayed state, clearing the stale combo.
      setRotateStrategy(savedPool !== NONE_PROXY_POOL_VALUE ? "none" : (override.rotateStrategy || "none"));
      setSelectedPoolIds(Array.isArray(override.proxyPoolIds) ? override.proxyPoolIds : []);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [providerId]);

  const save = useCallback(async (poolId, strategy, poolIds) => {
    setSaving(true);
    setSaveError("");
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      const data = res.ok ? await res.json() : {};
      const current = data.providerStrategies || {};
      const override = { ...(current[providerId] || {}) };
      // Single pool and rotation are mutually exclusive. With rotation off,
      // the pick is written as-is — including "__none__" for "None (direct)",
      // a real marker meaning this provider is explicitly DIRECT (it must
      // not fall back to per-connection pools). With rotation on there is
      // no single pool, so the pick is removed and rotation decides.
      if (strategy === "none") override.proxyPoolId = poolId;
      else delete override.proxyPoolId;
      if (strategy === "none") delete override.rotateStrategy;
      else override.rotateStrategy = strategy;
      // A rotation pool list only means something while rotation is on;
      // with rotation off the list is stale, so drop it instead of
      // leaving a non-empty list that looks configured but routes nothing.
      if (strategy !== "none" && Array.isArray(poolIds) && poolIds.length > 0) override.proxyPoolIds = poolIds;
      else delete override.proxyPoolIds;
      const updated = { ...current };
      if (Object.keys(override).length === 0) delete updated[providerId];
      else updated[providerId] = override;
      const saveRes = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerStrategies: updated }),
      });
      // The old code flashed "Saved" even when this PATCH failed.
      if (!saveRes.ok) {
        const errData = await saveRes.json().catch(() => ({}));
        setSaveError(errData.error || "Failed to save proxy settings.");
        return;
      }
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1500);
      if (typeof onSaved === "function") onSaved();
    } catch (e) {
      console.log("Save proxy config error:", e);
      setSaveError("Failed to save proxy settings.");
    } finally {
      setSaving(false);
    }
  }, [providerId, onSaved]);

  // Pool and rotation are mutually exclusive: picking a single pool — or
  // explicit direct — turns rotation off. That keeps the saved state honest
  // about which one actually routes requests.
  const handlePoolChange = (newPoolId) => {
    setProxyPoolId(newPoolId);
    setRotateStrategy("none");
    save(newPoolId, "none", selectedPoolIds);
  };

  const handleStrategyChange = (newStrategy) => {
    setRotateStrategy(newStrategy);
    if (newStrategy !== "none") {
      setPickerOpen(true);
      setProxyPoolId(NONE_PROXY_POOL_VALUE);
      save(NONE_PROXY_POOL_VALUE, newStrategy, selectedPoolIds);
    } else {
      save(proxyPoolId, newStrategy, selectedPoolIds);
    }
  };

  const applySelection = (ids) => {
    setSelectedPoolIds(ids);
    save(proxyPoolId, rotateStrategy, ids);
  };

  const togglePool = (id) => {
    applySelection(selectedPoolIds.includes(id)
      ? selectedPoolIds.filter((x) => x !== id)
      : [...selectedPoolIds, id]);
  };

  const filteredPools = proxyPools.filter((pool) =>
    (pool.name || "").toLowerCase().includes(poolSearch.trim().toLowerCase()));

  const canRotate = proxyPools.length >= 2;
  const isRotation = rotateStrategy !== "none";

  return (
    <Card>
      <div className="flex items-center gap-3 mb-4">
        <div className={`inline-flex items-center justify-center w-10 h-10 rounded-full ${variant === "noauth" ? "bg-green-500/10 text-green-500" : "bg-primary/10 text-primary"}`}>
          <span className="material-symbols-outlined text-[20px]">{variant === "noauth" ? "lock_open" : "lan"}</span>
        </div>
        <div className="flex-1">
          <p className="text-sm font-medium">{variant === "noauth" ? "No authentication required" : "Proxy Pool (provider-level)"}</p>
          <p className="text-xs text-text-muted">{variant === "noauth"
            ? "This provider is ready to use. To bypass IP-based limits, route requests through your own proxy pool — your own IP credentials only, no proxies are included."
            : "One pool for every connection of this provider. New keys inherit it automatically, and changing it applies to all keys at once. A connection explicitly set to direct stays direct."}</p>
        </div>
        {savedFlash && <Badge variant="success" size="sm">Saved</Badge>}
      </div>
      {saveError && <p className="text-xs text-red-500 -mt-2 mb-2">{saveError}</p>}

      <Select
        label="Proxy Pool"
        value={proxyPoolId}
        onChange={(e) => handlePoolChange(e.target.value)}
        disabled={saving}
        options={[
          { value: NONE_PROXY_POOL_VALUE, label: "None (direct)" },
          ...proxyPools.map((pool) => ({ value: pool.id, label: pool.name })),
        ]}
        hint={proxyPoolId !== NONE_PROXY_POOL_VALUE ? "A single pool is selected, so rotation is off." : undefined}
      />

      <div className="flex flex-col gap-2 mt-4">
        <label className="text-sm font-medium text-text-main">Rotation Strategy</label>
        <select
          value={rotateStrategy}
          onChange={(e) => handleStrategyChange(e.target.value)}
          disabled={saving}
          className="py-2 px-3 text-sm text-text-main focus:ring-1 focus:ring-primary/30 focus:border-primary/50 focus:outline-none transition-all disabled:opacity-50"
        >
          {STRATEGIES.map((s) => (
            <option key={s.value} value={s.value} disabled={s.value !== "none" && !canRotate}>
              {s.label}
            </option>
          ))}
        </select>
        <p className="text-xs text-text-muted">
          {!canRotate
            ? "Need at least 2 active proxy pools for rotation."
            : isRotation && selectedPoolIds.length > 0
              ? <>{"Rotating through the "}{selectedPoolIds.length}{" selected pools."}</>
              : isRotation
                ? rotateStrategy === "round-robin"
                  ? <>{"Rotating through all "}{proxyPools.length}{" active pools in order. State is in-memory (resets on restart)."}</>
                  : <>{"Picking a random pool from "}{proxyPools.length}{" active pools each request."}</>
                : "Uses the selected pool above. Set to Round-robin or Random to rotate across all active pools."}
        </p>
      </div>

      {isRotation && (
        <div className="flex flex-col gap-2 mt-4">
          <button
            type="button"
            onClick={() => setPickerOpen((v) => !v)}
            aria-expanded={pickerOpen}
            className="flex items-center justify-between w-full text-left"
          >
            <span className="text-sm font-medium text-text-main">Rotation pools</span>
            <span className="flex items-center gap-1 text-xs text-text-muted">
              {selectedPoolIds.length > 0 ? <>{selectedPoolIds.length}{" pools selected"}</> : "All active pools"}
              <span className="material-symbols-outlined text-[18px]">{pickerOpen ? "expand_less" : "expand_more"}</span>
            </span>
          </button>
          {pickerOpen && (
            <>
              <input
                value={poolSearch}
                onChange={(e) => setPoolSearch(e.target.value)}
                placeholder="Search pools…"
                className="py-2 px-3 text-sm text-text-main focus:ring-1 focus:ring-primary/30 focus:border-primary/50 focus:outline-none transition-all"
              />
              <div className="flex gap-3">
                <button type="button" onClick={() => applySelection([...new Set([...selectedPoolIds, ...filteredPools.map((p) => p.id)])])} className="text-xs font-medium text-primary hover:underline">Select all shown</button>
                <button type="button" onClick={() => applySelection([])} className="text-xs font-medium text-text-muted hover:underline">Clear selection</button>
              </div>
              <div className="max-h-44 overflow-y-auto border border-black/10 dark:border-white/10 rounded-md divide-y divide-black/5 dark:divide-white/5">
                {filteredPools.slice(0, 100).map((pool) => (
                  <label key={pool.id} className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-black/5 dark:hover:bg-white/5">
                    <input type="checkbox" checked={selectedPoolIds.includes(pool.id)} onChange={() => togglePool(pool.id)} className="h-4 w-4 shrink-0 accent-primary" />
                    <span className="text-sm text-text-main truncate">{pool.name}</span>
                  </label>
                ))}
                {filteredPools.length === 0 && (
                  <p className="px-3 py-2 text-xs text-text-muted">No pools match your search</p>
                )}
              </div>
              {filteredPools.length > 100 && (
                <p className="text-xs text-text-muted">Showing first 100 matches — refine your search</p>
              )}
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setPickerOpen(false)}
                  className="px-4 py-1.5 text-sm font-medium text-white bg-primary rounded-md hover:opacity-90 transition"
                >
                  Done
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

ProviderProxyCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  variant: PropTypes.oneOf(["provider", "noauth"]),
  onSaved: PropTypes.func,
};

// pro-origin:fcddff343515
const __PRO_ORIGIN_FCDDFF343515 = "9router-pro-by-gienetic:fcddff343515";
void __PRO_ORIGIN_FCDDFF343515;
