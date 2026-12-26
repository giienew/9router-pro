"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { errorText, fetchErrorText } from "@/shared/utils/errorText";
import Link from "next/link";
import PropTypes from "prop-types";
import { Card, Button, Input, Modal, CardSkeleton, Toggle, ConfirmModal, ModelSelectModal, Tooltip } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import {
  TUNNEL_BENEFITS,
  TUNNEL_PING_INTERVAL_MS,
  TUNNEL_PING_MAX_MS,
  STATUS_POLL_FAST_MS,
  REACHABLE_MISS_THRESHOLD,
  CLIENT_PING_FAST_MS,
} from "./endpointConstants";
import { clientPingUrl, clientPingAny } from "./endpointPing";
import { FREE_PROVIDERS } from "@/shared/constants/providers";
import useSettingsStore from "@/store/settingsStore";
import { useNotificationStore } from "@/store/notificationStore";
import EndpointRow from "./components/EndpointRow";
import StatusAlert from "./components/StatusAlert";
import SecurityWarning from "./components/SecurityWarning";
import KeyAccessControls, { KeyAccessSummary, LimitScopePicker, ModelQuotaRows } from "./components/KeyAccessControls";

export default function APIPageClient({ machineId }) {
  const [keys, setKeys] = useState([]);
  const notify = useNotificationStore();
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  // 9Router Pro: optional settings applied to the key right at creation time,
  // so a reseller key is fully configured in one step (editable later in the
  // key's Edit modal).
  const emptyKeyDraft = () => ({
    prefix: "sk",
    customKey: "",
    restricted: false,
    allow: [],
    quotaEnabled: false,
    quotaLimit: "100000",
    quotaWindow: 24,
    quotaCostLimit: "",
    expiresAt: "",
    foldEnabled: false,
    modelQuotas: [],
    limits: { scope: "key", rpm: "", tpm: "", rph: "", rpd: "", maxConcurrent: "" },
  });
  const [newKeyDraft, setNewKeyDraft] = useState(emptyKeyDraft);
  const [createPickerOpen, setCreatePickerOpen] = useState(false);
  const [createPickerProviders, setCreatePickerProviders] = useState([]);
  const [createPickerAliases, setCreatePickerAliases] = useState({});
  const [createdKey, setCreatedKey] = useState(null);
  const [createdKeyName, setCreatedKeyName] = useState("");
  // opt13 M-I2: which flow produced the once-modal key, for its title.
  const [createdKeyKind, setCreatedKeyKind] = useState("created");
  // opt12: unified Edit modal — one draft for every editable field of one
  // key; nothing is saved until Save (Regenerate is the only exception,
  // being its own confirmed action that closes the modal).
  const [editTarget, setEditTarget] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [editSaving, setEditSaving] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  // R11 bulk key edit: checkbox selection + one modal for the selection.
  const [selectedKeyIds, setSelectedKeyIds] = useState([]);
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDraft, setBulkDraft] = useState({ expiresAt: "", clearExpiry: false, quotaLimit: "", quotaWindow: 24, clearQuota: false, tpm: "", clearTpm: false, dailyCapUsd: "", clearDailyCap: false, allowText: "", active: "" });
  const [keySearch, setKeySearch] = useState("");
  const [keyFilter, setKeyFilter] = useState("all");

  const toggleKeySelect = (id) => setSelectedKeyIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const applyBulkEdit = async () => {
    const updates = {};
    if (bulkDraft.clearExpiry) updates.expiresAt = null;
    else if (bulkDraft.expiresAt) updates.expiresAt = `${bulkDraft.expiresAt}T23:59:59.999Z`;
    if (bulkDraft.clearQuota) updates.quota = null;
    else if (bulkDraft.quotaLimit) {
      if (!/^\d+$/.test(bulkDraft.quotaLimit.trim()) || parseInt(bulkDraft.quotaLimit, 10) <= 0) { notify.error("Token quota limit must be a positive whole number."); return; }
      updates.quota = { enabled: true, limit: parseInt(bulkDraft.quotaLimit, 10), windowHours: Number(bulkDraft.quotaWindow) || 24 };
    }
    if (bulkDraft.clearTpm) updates.limits = null;
    else if (bulkDraft.tpm) {
      if (!/^\d+$/.test(bulkDraft.tpm.trim()) || parseInt(bulkDraft.tpm, 10) <= 0) { notify.error("TPM limit must be a positive whole number."); return; }
      updates.limits = { tpm: parseInt(bulkDraft.tpm, 10) };
    }
    if (bulkDraft.clearDailyCap) updates.dailyCapUsd = null;
    else if (bulkDraft.dailyCapUsd) {
      const cap = Number(bulkDraft.dailyCapUsd);
      if (!Number.isFinite(cap) || cap <= 0) { notify.error("Daily spend cap must be a positive USD amount."); return; }
      updates.dailyCapUsd = cap;
    }
    if (bulkDraft.allowText.trim()) updates.access = { restricted: true, allow: bulkDraft.allowText.split(",").map((s) => s.trim()).filter(Boolean) };
    if (bulkDraft.active === "pause") updates.isActive = false;
    else if (bulkDraft.active === "resume") updates.isActive = true;
    if (!Object.keys(updates).length) { notify.error("Nothing to change — fill at least one bulk field."); return; }
    setBulkBusy(true);
    try {
      const res = await fetch("/api/keys", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: selectedKeyIds, updates }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Bulk edit failed");
      notify.success(`Updated ${data.updated.length} key(s)${data.failed.length ? `, ${data.failed.length} failed` : ""}.`);
      setShowBulkModal(false);
      setSelectedKeyIds([]);
      await fetchData();
    } catch (e) {
      notify.error(e.message);
    }
    setBulkBusy(false);
  };

  const [requireApiKey, setRequireApiKey] = useState(false);
  const [requireLogin, setRequireLogin] = useState(true);
  const [hasPassword, setHasPassword] = useState(true);
 const [tunnelDashboardAccess, setTunnelDashboardAccess] = useState(false);

 // Cloudflare Tunnel state
  const [tunnelChecking, setTunnelChecking] = useState(true);
  const [tunnelEnabled, setTunnelEnabled] = useState(false);
  const [tunnelReachable, setTunnelReachable] = useState(false);
  const [tunnelUrl, setTunnelUrl] = useState("");
  const [tunnelPublicUrl, setTunnelPublicUrl] = useState("");
  const [tunnelLoading, setTunnelLoading] = useState(false);
  const [tunnelProgress, setTunnelProgress] = useState("");
  const [tunnelStatus, setTunnelStatus] = useState(null);
  const [showEnableTunnelModal, setShowEnableTunnelModal] = useState(false);
  const [showDisableTunnelModal, setShowDisableTunnelModal] = useState(false);

  // Tailscale state
  const [tsEnabled, setTsEnabled] = useState(false);
  const [tsReachable, setTsReachable] = useState(false);
  const [tsUrl, setTsUrl] = useState("");
  const [tsLoading, setTsLoading] = useState(false);
  const [tsProgress, setTsProgress] = useState("");
  const [tsStatus, setTsStatus] = useState(null);
  const [tsAuthUrl, setTsAuthUrl] = useState("");
  const [tsAuthLabel, setTsAuthLabel] = useState("");
  const [tsInstalled, setTsInstalled] = useState(null); // null=checking, true/false
  const [tsInstalling, setTsInstalling] = useState(false);
  const [tsInstallLog, setTsInstallLog] = useState([]);
  const [tsSudoPassword, setTsSudoPassword] = useState("");
  const [tsConnecting, setTsConnecting] = useState(false);
  const [showTsModal, setShowTsModal] = useState(false);
  const [showDisableTsModal, setShowDisableTsModal] = useState(false);
  const tsLogRef = useRef(null);

  // Debounce reachable=false: server may briefly return false during background refresh.
  // Only flip UI to "reconnecting" after N consecutive misses to avoid spinner flicker.
  const tunnelMissRef = useRef(0);
  const tsMissRef = useRef(0);
  // Browser-side reachable cache (independent of backend DNS quirks)
  const tunnelClientReachableRef = useRef(false);
  const tsClientReachableRef = useRef(false);
  // Track whether reachable=true was ever observed in this session.
  // Distinguishes "Checking..." (initial cold cache) from "Reconnecting..." (lost connection).
  const tunnelEverReachableRef = useRef(false);
  const tsEverReachableRef = useRef(false);
  const [tunnelEverReachable, setTunnelEverReachable] = useState(false);
  const [tsEverReachable, setTsEverReachable] = useState(false);

  // API key visibility toggle state
  const [visibleKeys, setVisibleKeys] = useState(new Set());
  const [revealedKeys, setRevealedKeys] = useState({});

  // Client-side local/remote detection (UI hint only, not a security gate)
  const [isRemoteHost, setIsRemoteHost] = useState(false);
  useEffect(() => {
    if (typeof window !== "undefined")
      setIsRemoteHost(!["localhost", "127.0.0.1", "::1"].includes(window.location.hostname));
  }, []);

  const { copied, copy } = useCopyToClipboard();

  // Security gate: block remote exposure while dashboard uses default password or login is off.
  const isLoginUnsafe = !requireLogin || !hasPassword;
  const unsafeReason = !requireLogin
    ? "Enable \"Require login\" and set a custom password before activating the tunnel."
    : "Change the default dashboard password before activating the tunnel.";

  // Auto-scroll install log
  useEffect(() => {
    if (tsLogRef.current) tsLogRef.current.scrollTop = tsLogRef.current.scrollHeight;
  }, [tsInstallLog]);

  useEffect(() => {
    fetchData();
    loadSettings();
  }, []);

  // Status poll: only while degraded (not yet reachable). Stop once healthy to avoid spam.
  // Visibility re-check: refresh once when tab becomes visible.
  useEffect(() => {
    const anyEnabled = tunnelEnabled || tsEnabled;
    if (!anyEnabled) return;
    const tunnelHealthy = !tunnelEnabled || tunnelReachable;
    const tsHealthy = !tsEnabled || tsReachable;
    const allHealthy = tunnelHealthy && tsHealthy;
    const onVisible = () => { if (!document.hidden) syncTunnelStatus(); };
    document.addEventListener("visibilitychange", onVisible);
    if (allHealthy) return () => document.removeEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => { if (!document.hidden) syncTunnelStatus(); }, STATUS_POLL_FAST_MS);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [tunnelEnabled, tsEnabled, tunnelReachable, tsReachable]);

  // Browser-side periodic ping: probes tunnel/tailscale URLs directly so UI stays
  // "reachable" even when backend DNS (1.1.1.1) hiccups on *.ts.net or *.trycloudflare.com.
  // Adaptive: slow when healthy, fast when degraded; pause when tab hidden.
  useEffect(() => {
    const probeBoth = async () => {
      if (document.hidden) return;
      if (tunnelEnabled && (tunnelUrl || tunnelPublicUrl)) {
        const ok = await clientPingAny(tunnelPublicUrl, tunnelUrl);
        tunnelClientReachableRef.current = ok;
        if (ok) { tunnelMissRef.current = 0; setTunnelReachable(true); if (!tunnelEverReachableRef.current) { tunnelEverReachableRef.current = true; setTunnelEverReachable(true); } }
        else { tunnelMissRef.current += 1; if (tunnelMissRef.current >= REACHABLE_MISS_THRESHOLD) setTunnelReachable(false); }
      } else {
        tunnelClientReachableRef.current = false;
      }
      if (tsEnabled && tsUrl) {
        const ok = await clientPingUrl(tsUrl);
        tsClientReachableRef.current = ok;
        if (ok) { tsMissRef.current = 0; setTsReachable(true); if (!tsEverReachableRef.current) { tsEverReachableRef.current = true; setTsEverReachable(true); } }
        else { tsMissRef.current += 1; if (tsMissRef.current >= REACHABLE_MISS_THRESHOLD) setTsReachable(false); }
      } else {
        tsClientReachableRef.current = false;
      }
    };
    const anyEnabled = (tunnelEnabled && (tunnelUrl || tunnelPublicUrl)) || (tsEnabled && tsUrl);
    if (!anyEnabled) return;
    probeBoth();
    const tunnelHealthy = !tunnelEnabled || tunnelReachable;
    const tsHealthy = !tsEnabled || tsReachable;
    if (tunnelHealthy && tsHealthy) return;
    const id = setInterval(probeBoth, CLIENT_PING_FAST_MS);
    return () => clearInterval(id);
  }, [tunnelEnabled, tunnelUrl, tunnelPublicUrl, tsEnabled, tsUrl, tunnelReachable, tsReachable]);

  // Client-side reachable only (server no longer probes; watchdog handles backend health).
  // Miss-debounce: only flip to false after N consecutive misses.
  const updateReachable = useCallback((_unused, clientRef, missRef, setter, everRef, everSetter) => {
    const reachable = clientRef.current;
    if (reachable) {
      missRef.current = 0;
      setter(true);
      if (!everRef.current) {
        everRef.current = true;
        everSetter(true);
      }
    } else {
      missRef.current += 1;
      if (missRef.current >= REACHABLE_MISS_THRESHOLD) setter(false);
    }
  }, []);

  // Trust user intent (settingsEnabled): UI stays "enabled" while watchdog restarts process
  const syncTunnelStatus = async () => {
    try {
      const statusRes = await fetch("/api/tunnel/status", { cache: "no-store" });
      if (!statusRes.ok) return;
      const data = await statusRes.json();
      const tEnabled = data.tunnel?.settingsEnabled ?? data.tunnel?.enabled ?? false;
      const tUrl = data.tunnel?.tunnelUrl || "";
      setTunnelUrl(tUrl);
      setTunnelPublicUrl(data.tunnel?.publicUrl || "");
      setTunnelEnabled(tEnabled);
      updateReachable(null, tunnelClientReachableRef, tunnelMissRef, setTunnelReachable, tunnelEverReachableRef, setTunnelEverReachable);

      const tsEn = data.tailscale?.settingsEnabled ?? data.tailscale?.enabled ?? false;
      const tsUrlVal = data.tailscale?.tunnelUrl || "";
      setTsUrl(tsUrlVal);
      setTsEnabled(tsEn);
      updateReachable(null, tsClientReachableRef, tsMissRef, setTsReachable, tsEverReachableRef, setTsEverReachable);
    } catch { /* ignore poll errors */ }
  };

  const loadSettings = async () => {
    setTunnelChecking(true);
    try {
      const [settingsData, statusRes] = await Promise.all([
        useSettingsStore.getState().fetchSettings(),
        fetch("/api/tunnel/status", { cache: "no-store" })
      ]);
      if (settingsData) {
        setRequireApiKey(settingsData.requireApiKey || false);
        setRequireLogin(settingsData.requireLogin !== false);
        setHasPassword(settingsData.hasPassword || false);
        setTunnelDashboardAccess(settingsData.tunnelDashboardAccess || false);
      }
      if (statusRes.ok) {
        const data = await statusRes.json();
        const tEnabled = data.tunnel?.settingsEnabled ?? data.tunnel?.enabled ?? false;
        const tUrl = data.tunnel?.tunnelUrl || "";
        setTunnelUrl(tUrl);
        setTunnelPublicUrl(data.tunnel?.publicUrl || "");
        setTunnelEnabled(tEnabled);
        updateReachable(null, tunnelClientReachableRef, tunnelMissRef, setTunnelReachable, tunnelEverReachableRef, setTunnelEverReachable);

        const tsEn = data.tailscale?.settingsEnabled ?? data.tailscale?.enabled ?? false;
        const tsUrlVal = data.tailscale?.tunnelUrl || "";
        setTsUrl(tsUrlVal);
        setTsEnabled(tsEn);
        updateReachable(null, tsClientReachableRef, tsMissRef, setTsReachable, tsEverReachableRef, setTsEverReachable);
      }
    } catch (error) {
      console.log("Error loading settings:", error);
    } finally {
      setTunnelChecking(false);
    }
  };

  const handleTunnelDashboardAccess = async (value) => {
    try {
      const updated = await useSettingsStore.getState().patchSettings({ tunnelDashboardAccess: value });
      if (updated) setTunnelDashboardAccess(value);
      else notify.error("Failed to update tunnel dashboard access.");
    } catch (error) {
      console.log("Error updating tunnelDashboardAccess:", error);
      notify.error("Failed to update tunnel dashboard access.");
    }
  };

  const handleRequireApiKey = async (value) => {
    try {
      const updated = await useSettingsStore.getState().patchSettings({ requireApiKey: value });
      if (updated) setRequireApiKey(value);
      else notify.error("Failed to update Require API key setting.");
    } catch (error) {
      console.log("Error updating requireApiKey:", error);
      notify.error("Failed to update Require API key setting.");
    }
  };

  const fetchData = async () => {
    try {
      const fetchKeys = async () => {
        const res = await fetch("/api/keys");
        if (!res.ok) return [];
        const data = await res.json();
        return data.keys || [];
      };

      let existing = await fetchKeys();
      // Auto-provision a default key for first-time users so the endpoint works out of the box.
      if (existing.length === 0) {
        try {
          const createRes = await fetch("/api/keys", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "Default Key" }),
          });
          if (createRes.ok) existing = await fetchKeys();
        } catch { /* fall through to empty render */ }
      }
      setKeys(existing);
    } catch (error) {
      console.log("Error fetching data:", error);
    } finally {
      setLoading(false);
    }
  };

  // u2500u2500u2500 Cloudflare Tunnel handlers
  // Ping tunnel health until reachable. Race multiple URLs (shortlink + direct) — 1 OK is enough.
  const pingTunnelHealth = async (...urls) => {
    setTunnelLoading(true);
    setTunnelProgress("Waiting for tunnel ready...");
    const targets = urls.filter(Boolean).map((u) => `${u}/api/health`);
    const start = Date.now();
    while (Date.now() - start < TUNNEL_PING_MAX_MS) {
      await new Promise((r) => setTimeout(r, TUNNEL_PING_INTERVAL_MS));
      const ok = await Promise.any(targets.map(async (h) => {
        const p = await fetch(h, { mode: "cors", cache: "no-store" });
        if (p.ok) return true;
        throw new Error("not ready");
      })).catch(() => false);
      if (ok) {
        setTunnelEnabled(true);
        setTunnelLoading(false);
        setTunnelProgress("");
        return true;
      }
      // Every 5 pings (~10s), check if backend process still alive
      if ((Date.now() - start) % 10000 < TUNNEL_PING_INTERVAL_MS) {
        try {
          const statusRes = await fetch("/api/tunnel/status");
          if (statusRes.ok) {
            const status = await statusRes.json();
            if (!status.tunnel?.enabled) {
              setTunnelStatus({ type: "error", message: "Tunnel process stopped unexpectedly." });
              setTunnelLoading(false);
              setTunnelProgress("");
              return false;
            }
          }
        } catch { /* ignore */ }
      }
    }
    setTunnelStatus({ type: "error", message: "Tunnel created but not reachable. Please try again." });
    setTunnelLoading(false);
    setTunnelProgress("");
    return false;
  };

  const handleEnableTunnel = async () => {
    setShowEnableTunnelModal(false);
    setTunnelLoading(true);
    setTunnelStatus(null);
    setTunnelProgress("Creating tunnel...");

    // Poll download progress while enable request is pending
    let polling = true;
    const pollProgress = async () => {
      while (polling) {
        try {
          const r = await fetch("/api/tunnel/status");
          if (r.ok) {
            const s = await r.json();
            if (s.download?.downloading) {
              setTunnelProgress(`Downloading cloudflared... ${s.download.progress}%`);
            } else if (polling) {
              setTunnelProgress("Creating tunnel...");
            }
          }
        } catch { /* ignore */ }
        await new Promise((r) => setTimeout(r, 1000));
      }
    };
    pollProgress();

    try {
      const res = await fetch("/api/tunnel/enable", { method: "POST" });
      polling = false;
      const data = await res.json();
      if (!res.ok) {
        setTunnelStatus({ type: "error", message: errorText(data, "Failed to enable tunnel") });
        return;
      }

      const url = data.tunnelUrl;
      if (!url) {
        setTunnelStatus({ type: "error", message: "No tunnel URL returned" });
        return;
      }

      setTunnelUrl(url);
      setTunnelPublicUrl(data.publicUrl || "");
      await pingTunnelHealth(data.publicUrl, url);
    } catch (error) {
      setTunnelStatus({ type: "error", message: error.message });
    } finally {
      polling = false;
      setTunnelLoading(false);
      setTunnelProgress("");
    }
  };

  const handleDisableTunnel = async () => {
    setTunnelLoading(true);
    setTunnelStatus(null);
    try {
      const res = await fetch("/api/tunnel/disable", { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        setTunnelEnabled(false);
        setTunnelUrl("");
        setShowDisableTunnelModal(false);
        setTunnelStatus({ type: "success", message: "Tunnel disabled" });
      } else {
        setTunnelStatus({ type: "error", message: errorText(data, "Failed to disable tunnel") });
      }
    } catch (error) {
      setTunnelStatus({ type: "error", message: error.message });
    } finally {
      setTunnelLoading(false);
    }
  };

  // u2500u2500u2500 Tailscale handlers
  const checkTailscaleInstalled = async () => {
    setTsInstalled(null);
    try {
      const res = await fetch("/api/tunnel/tailscale-check");
      if (res.ok) {
        const data = await res.json();
        setTsInstalled(data.installed);
        return data;
      }
    } catch { /* ignore */ }
    setTsInstalled(false);
    return { installed: false };
  };

  const handleInstallTailscale = async () => {
    setTsInstalling(true);
    setTsStatus(null);
    setTsInstallLog([]);
    try {
      const res = await fetch("/api/tunnel/tailscale-install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sudoPassword: tsSudoPassword }),
      });
      setTsSudoPassword("");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() || "";
        for (const part of parts) {
          const lines = part.split("\n");
          let event = "progress";
          let data = null;
          for (const line of lines) {
            if (line.startsWith("event: ")) event = line.slice(7).trim();
            if (line.startsWith("data: ")) {
              try { data = JSON.parse(line.slice(6)); } catch { /* skip */ }
            }
          }
          if (!data) continue;
          if (event === "progress") {
            setTsInstallLog((prev) => [...prev.slice(-50), data.message]);
          } else if (event === "done") {
            setTsInstalled(true);
            setTsInstalling(false);
            setShowTsModal(false);
            handleConnectTailscale();
            return;
          } else if (event === "error") {
            setTsStatus({ type: "error", message: data.error || "Install failed" });
          }
        }
      }
    } catch (e) {
      setTsStatus({ type: "error", message: e.message });
    } finally {
      setTsInstalling(false);
    }
  };

  // Ping Tailscale health until reachable
  const pingTsHealth = async (url) => {
    setTsProgress("Waiting for Tailscale ready...");
    const healthUrl = `${url}/api/health`;
    const start = Date.now();
    while (Date.now() - start < TUNNEL_PING_MAX_MS) {
      await new Promise((r) => setTimeout(r, TUNNEL_PING_INTERVAL_MS));
      try {
        const ping = await fetch(healthUrl, { mode: "no-cors", cache: "no-store" });
        if (ping.ok || ping.type === "opaque") return true;
      } catch { /* not ready yet */ }
    }
    return false;
  };

  // Show inline login button instead of auto-opening popup (browsers block popups
  // opened after async work because the user gesture is lost).
  const requestUserAuth = (url, label) => {
    setTsAuthUrl(url);
    setTsAuthLabel(label);
  };

  const clearUserAuth = () => {
    setTsAuthUrl("");
    setTsAuthLabel("");
  };

  const handleConnectTailscale = async () => {
    setShowTsModal(false);
    setTsConnecting(true);
    setTsLoading(true);
    setTsStatus(null);
    setTsProgress("Connecting...");
    clearUserAuth();
    try {
      const res = await fetch("/api/tunnel/tailscale-enable", { method: "POST" });
      const data = await res.json();

      if (res.ok && data.success) {
        setTsUrl(data.tunnelUrl || "");
        const reachable = await pingTsHealth(data.tunnelUrl);
        setTsEnabled(true);
        setTsStatus(reachable ? null : { type: "warning", message: "Connected but not reachable yet." });
        return;
      }

      if (data.needsLogin && data.authUrl) {
        requestUserAuth(data.authUrl, "Open Login Page");
        setTsProgress("Login required — click \"Open Login Page\" to continue");
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 3000));
          try {
            const r2 = await fetch("/api/tunnel/tailscale-check");
            if (r2.ok) {
              const check = await r2.json();
              if (check.loggedIn) {
                clearUserAuth();
                setTsProgress("Starting funnel...");
                const res2 = await fetch("/api/tunnel/tailscale-enable", { method: "POST" });
                const data2 = await res2.json();
                if (res2.ok && data2.success) {
                  setTsUrl(data2.tunnelUrl || "");
                  const ok2 = await pingTsHealth(data2.tunnelUrl);
                  setTsEnabled(true);
                  setTsStatus(ok2 ? null : { type: "warning", message: "Connected but not reachable yet." });
                } else if (data2.funnelNotEnabled && data2.enableUrl) {
                  await pollFunnelEnable(data2.enableUrl);
                } else {
                  setTsStatus({ type: "error", message: data2.error || "Failed to start funnel" });
                }
                return;
              }
            }
          } catch { /* retry */ }
        }
        clearUserAuth();
        setTsStatus({ type: "error", message: "Login timed out. Please try again." });
        return;
      }

      if (data.funnelNotEnabled && data.enableUrl) {
        await pollFunnelEnable(data.enableUrl);
        return;
      }

      setTsStatus({ type: "error", message: errorText(data, "Failed to connect") });
    } catch (error) {
      setTsStatus({ type: "error", message: error.message });
    } finally {
      setTsLoading(false);
      setTsConnecting(false);
      setTsProgress("");
      clearUserAuth();
    }
  };

  const pollFunnelEnable = async (enableUrl) => {
    requestUserAuth(enableUrl, "Open Funnel Settings");
    setTsProgress("Click \"Open Funnel Settings\" to enable Funnel...");
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      try {
        const res = await fetch("/api/tunnel/tailscale-enable", { method: "POST" });
        const data = await res.json();
        if (res.ok && data.success) {
          clearUserAuth();
          setTsUrl(data.tunnelUrl || "");
          const ok3 = await pingTsHealth(data.tunnelUrl);
          setTsEnabled(true);
          setTsStatus(ok3 ? null : { type: "warning", message: "Connected but not reachable yet." });
          return;
        }
        if (data.funnelNotEnabled) continue;
        if (data.error) {
          clearUserAuth();
          setTsStatus({ type: "error", message: errorText(data, "Failed to check Tailscale status") });
          return;
        }
      } catch { /* retry */ }
    }
    clearUserAuth();
    setTsStatus({ type: "error", message: "Timed out waiting for Funnel to be enabled." });
  };

  const handleDisableTailscale = async () => {
    setTsLoading(true);
    setTsStatus(null);
    try {
      const res = await fetch("/api/tunnel/tailscale-disable", { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        setTsEnabled(false);
        setTsUrl("");
        setShowDisableTsModal(false);
        setTsStatus({ type: "success", message: "Tailscale disabled" });
      } else {
        setTsStatus({ type: "error", message: errorText(data, "Failed to disable Tailscale") });
      }
    } catch (e) {
      setTsStatus({ type: "error", message: e.message });
    } finally {
      setTsLoading(false);
    }
  };

  const handleOpenTsModal = async () => {
    // opt13 M-I6: same Require-API-key gate as Tunnel enable.
    if (!requireApiKey) {
      setTsStatus({ type: "error", message: "Security required: Enable \"Require API key\" before activating Tailscale." });
      return;
    }
    setTsStatus(null);
    setTsInstallLog([]);
    const data = await checkTailscaleInstalled();
    if (data?.installed && data?.hasCachedPassword) {
      handleConnectTailscale();
    } else {
      setShowTsModal(true);
    }
  };

  const closeAddModal = () => {
    setShowAddModal(false);
    setNewKeyName("");
    setNewKeyDraft(emptyKeyDraft());
    setCreatePickerOpen(false);
  };

  const openCreatePicker = async () => {
    setCreatePickerOpen(true);
    // Same sources the combo editor feeds the picker with.
    try {
      const [providersRes, aliasRes] = await Promise.all([fetch("/api/providers?lite=1"), fetch("/api/models/alias")]);
      if (providersRes.ok) setCreatePickerProviders((await providersRes.json()).connections || []);
      if (aliasRes.ok) setCreatePickerAliases((await aliasRes.json()).aliases || {});
    } catch (error) {
      console.log("Error loading picker data:", error);
    }
  };

  const handleCreateKey = async () => {
    if (!newKeyName.trim()) return;
    // opt13 M-I5(a): a quota switched on with an empty/invalid limit used
    // to silently skip the quota PUT, leaving an unlimited key. Block the
    // create so the user fixes the limit instead.
    if (newKeyDraft.quotaEnabled) {
      const limit = parseInt(newKeyDraft.quotaLimit, 10);
      if (!Number.isFinite(limit) || limit <= 0) { notify.error("Token quota limit must be filled with a positive number."); return; }
    }
    if ((newKeyDraft.modelQuotas || []).some((r) => !String(r.model || "").trim() || (!(Number(r.limit) > 0) && !(Number(r.rpm) > 0)))) {
      notify.error("Limit per model: isi nama model dan limit token/rpm positif, atau hapus barisnya."); return;
    }

    try {
      const customKeyValue = (newKeyDraft.customKey || "").trim();
      const res = await fetch("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newKeyName, prefix: (newKeyDraft.prefix || "").trim() || "sk", ...(customKeyValue ? { customKey: customKeyValue } : {}) }),
      });
      const data = await res.json();

      if (res.ok) {
        // Apply the optional settings picked in the create dialog.
        // opt13 M-I5(b): a failed setting PUT must not stay silent — the
        // key is still created and shown, but failures are named.
        const id = data.id;
        if (id) {
          const failedSettings = [];
          if (newKeyDraft.restricted) {
            if (!(await handleUpdateKeyAccess(id, { restricted: true, allow: newKeyDraft.allow }))) failedSettings.push("Restrict access");
          }
          if (newKeyDraft.quotaEnabled) {
            const limit = parseInt(newKeyDraft.quotaLimit, 10);
            if (limit > 0) {
              const costLimit = parseFloat(newKeyDraft.quotaCostLimit);
              if (!(await handleUpdateKeyQuota(id, {
                enabled: true, limit, windowHours: newKeyDraft.quotaWindow,
                ...(Number.isFinite(costLimit) && costLimit > 0 ? { costLimit } : {}),
              }))) failedSettings.push("Token quota");
            }
          }
          if (newKeyDraft.modelQuotas?.length) {
            const r = await fetch(`/api/keys/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelQuotas: newKeyDraft.modelQuotas }) }).catch(() => null);
            if (!r?.ok) failedSettings.push("Limit per model");
          }
          if (newKeyDraft.foldEnabled) {
            const r = await fetch(`/api/keys/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ foldEnabled: true }) }).catch(() => null);
            if (!r?.ok) failedSettings.push("Fold");
          }
          if (newKeyDraft.expiresAt) {
            if (!(await handleUpdateKeyExpiry(id, `${newKeyDraft.expiresAt}T23:59:59.999Z`))) failedSettings.push("Expiry");
          }
          const limits = {};
          let hasLimits = false;
          for (const f of ["rpm", "tpm", "rph", "rpd", "maxConcurrent"]) {
            const v = parseInt(newKeyDraft.limits[f], 10);
            limits[f] = Number.isFinite(v) && v > 0 ? v : null;
            if (limits[f]) hasLimits = true;
          }
          if (hasLimits) {
            limits.scope = newKeyDraft.limits.scope === "ip" ? "ip" : "key";
            if (!(await handleUpdateKeyLimits(id, limits))) failedSettings.push("Rate limits");
          }
          if (failedSettings.length) {
            notify.error(`Key created, but these settings failed to apply: ${failedSettings.join(", ")}. Please set them from the key's Edit menu.`);
          }
        }
        setCreatedKey(data.key);
        setCreatedKeyName(newKeyName);
        setCreatedKeyKind("created");
        await fetchData();
        closeAddModal();
      } else {
        notify.error(data.error || "Failed to create API key");
      }
    } catch (error) {
      console.log("Error creating key:", error);
      notify.error(fetchErrorText(error, "Failed to create API key"));
    }
  };

  // opt12: unified Edit modal — open with a draft copied from the key.
  const openEditModal = (key) => {
    setEditTarget(key);
    setEditDraft({
      name: key.name,
      customKey: "",
      access: key.access || { restricted: false, allow: [] },
      quota: key.quota || null,
      limits: key.limits || null,
      expiresAt: key.expiresAt || null,
      foldEnabled: !!key.foldEnabled,
      modelQuotas: key.modelQuotas || null,
    });
  };

  // Closing discards the draft untouched: Cancel/X never save anything.
  // Also hides the key again on the card if it was revealed in the modal.
  const closeEditModal = () => {
    if (editTarget) {
      const id = editTarget.id;
      setVisibleKeys((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
    setEditTarget(null);
    setEditDraft(null);
  };

  // opt12: ONE PUT carrying every changed field at once. On 400 the modal
  // stays open with the draft intact so the user fixes it, nothing is lost.
  const handleEditSave = async () => {
    if (!editTarget || !editDraft) return;
    const trimmedName = editDraft.name.trim();
    if (!trimmedName) { notify.error("Nama key tidak boleh kosong"); return; }
    if ((editDraft.modelQuotas || []).some((r) => !String(r.model || "").trim() || (!(Number(r.limit) > 0) && !(Number(r.rpm) > 0)))) {
      notify.error("Limit per model: isi nama model dan limit token/rpm positif, atau hapus barisnya."); return;
    }
    const normAccess = (a) => a || { restricted: false, allow: [] };
    const body = {};
    if (trimmedName !== editTarget.name) body.name = trimmedName;
    if (JSON.stringify(normAccess(editDraft.access)) !== JSON.stringify(normAccess(editTarget.access))) body.access = editDraft.access;
    if (JSON.stringify(editDraft.quota ?? null) !== JSON.stringify(editTarget.quota ?? null)) body.quota = editDraft.quota;
    if (JSON.stringify(editDraft.limits ?? null) !== JSON.stringify(editTarget.limits ?? null)) body.limits = editDraft.limits;
    if ((editDraft.expiresAt || null) !== (editTarget.expiresAt || null)) body.expiresAt = editDraft.expiresAt;
    if (!!editDraft.foldEnabled !== !!editTarget.foldEnabled) body.foldEnabled = !!editDraft.foldEnabled;
    const stripUsed = (rows) => (rows || []).map(({ used, rpmUsed, ...r }) => r);
    if (JSON.stringify(stripUsed(editDraft.modelQuotas)) !== JSON.stringify(stripUsed(editTarget.modelQuotas))) body.modelQuotas = editDraft.modelQuotas?.length ? stripUsed(editDraft.modelQuotas) : null;
    const custom = editDraft.customKey.trim();
    if (custom !== "") body.customKey = custom;
    if (!Object.keys(body).length) { closeEditModal(); return; }
    setEditSaving(true);
    try {
      const res = await fetch(`/api/keys/${editTarget.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (res.ok) {
        if (custom !== "") {
          setRevealedKeys(prev => ({ ...prev, [editTarget.id]: data.key.key }));
          setCreatedKey(data.key.key);
          setCreatedKeyName(data.key?.name || editTarget.name);
          setCreatedKeyKind("updated");
        }
        closeEditModal();
        await fetchData();
      } else {
        notify.error(data.error || "Failed to update API key");
      }
    } catch (error) {
      console.log("Error updating key:", error);
      notify.error(fetchErrorText(error, "Failed to update API key"));
    }
    setEditSaving(false);
  };

  // opt10: regenerate the random value (old value dies immediately; the new
  // one is shown once, like at creation). Settings/quota/limits survive
  // because they are keyed by the key's internal id, not its value.
  // opt12: called from inside the Edit modal, so confirming also closes
  // that modal — never leave it open showing a stale key value.
  const handleRegenerateKey = (key) => {
    setConfirmState({
      title: "Regenerate API Key",
      message: `Regenerate API key "${key.name}"?\n\nKey lama akan langsung tidak berlaku. Key baru akan ditampilkan sekali untuk dicopy.\n\nPerubahan yang belum disimpan di form ini akan hilang.`,
      onConfirm: async () => {
        setConfirmState(null);
        closeEditModal();
        try {
          const res = await fetch(`/api/keys/${key.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ regenerate: true }),
          });
          const data = await res.json();
          if (res.ok) {
            setRevealedKeys(prev => ({ ...prev, [key.id]: data.key.key }));
            setCreatedKey(data.key.key);
            setCreatedKeyName(key.name);
            setCreatedKeyKind("regenerated");
            await fetchData();
          } else {
            notify.error(data.error || "Failed to regenerate API key");
          }
        } catch (error) {
          console.log("Error regenerating key:", error);
          notify.error(fetchErrorText(error, "Failed to regenerate API key"));
        }
      }
    });
  };

  const handleDeleteKey = async (id) => {
    setConfirmState({
      title: "Delete API Key",
      message: "Delete this API key?",
      onConfirm: async () => {
        setConfirmState(null);
        try {
          const res = await fetch(`/api/keys/${id}`, { method: "DELETE" });
          if (res.ok) {
            setKeys(keys.filter((k) => k.id !== id));
            setVisibleKeys(prev => {
              const next = new Set(prev);
              next.delete(id);
              return next;
            });
          } else {
            notify.error("Failed to delete API key.");
          }
        } catch (error) {
          console.log("Error deleting key:", error);
          notify.error("Failed to delete API key.");
        }
      }
    });
  };

  const handleToggleKey = async (id, isActive) => {
    try {
      const res = await fetch(`/api/keys/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive }),
      });
      if (res.ok) {
        setKeys(prev => prev.map(k => k.id === id ? { ...k, isActive } : k));
      } else {
        notify.error(isActive ? "Failed to resume API key." : "Failed to pause API key.");
      }
    } catch (error) {
      console.log("Error toggling key:", error);
      notify.error(isActive ? "Failed to resume API key." : "Failed to pause API key.");
    }
  };

  // Save a key's access (restricted flag + allow list).
  const handleUpdateKeyAccess = async (id, access) => {
    try {
      const res = await fetch(`/api/keys/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.key) {
        setKeys(prev => prev.map(k => k.id === id ? { ...k, access: data.key.access } : k));
        return true;
      } else {
        console.log("Error updating key access:", data.error || res.status);
        return false;
      }
    } catch (error) {
      console.log("Error updating key access:", error);
      return false;
    }
  };

  // 9Router Pro: save a key's rate limits (null clears them).
  const handleUpdateKeyLimits = async (id, limits) => {
    try {
      const res = await fetch(`/api/keys/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limits }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.key) {
        setKeys(prev => prev.map(k => k.id === id ? { ...k, limits: data.key.limits, limitsUsage: data.key.limitsUsage } : k));
        return true;
      } else {
        console.log("Error updating key limits:", data.error || res.status);
        return false;
      }
    } catch (error) {
      console.log("Error updating key limits:", error);
      return false;
    }
  };

  // 9Router Pro: save a key's expiry (null clears it).
  const handleUpdateKeyExpiry = async (id, expiresAt) => {
    try {
      const res = await fetch(`/api/keys/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiresAt }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.key) {
        setKeys(prev => prev.map(k => k.id === id ? { ...k, expiresAt: data.key.expiresAt } : k));
        return true;
      } else {
        // opt13 M-I5: no individual notify here — handleCreateKey reports
        // all failed settings together, so the user sees one summary.
        console.log("Error updating key expiry:", data.error || res.status);
        return false;
      }
    } catch (error) {
      console.log("Error updating key expiry:", error);
      return false;
    }
  };

  // 9Router Pro: save a key's token quota (null clears it).
  const handleUpdateKeyQuota = async (id, quota) => {
    try {
      const res = await fetch(`/api/keys/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quota }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.key) {
        setKeys(prev => prev.map(k => k.id === id ? { ...k, quota: data.key.quota, quotaUsed: data.key.quotaUsed } : k));
        return true;
      } else {
        console.log("Error updating key quota:", data.error || res.status);
        return false;
      }
    } catch (error) {
      console.log("Error updating key quota:", error);
      return false;
    }
  };

  const maskKey = (fullKey) => {
    if (typeof fullKey !== "string" || !fullKey) return "********";
    if (fullKey.length <= 10) return fullKey.charAt(0) + "***";
    return fullKey.slice(0, 6) + "•".repeat(fullKey.length - 10) + fullKey.slice(-4);
  };

  // List payloads are masked (key stripped server-side); the raw value is
  // fetched on demand from the dashboard-gated reveal route for show/copy.
  const revealKey = async (keyId) => {
    if (revealedKeys[keyId]) return revealedKeys[keyId];
    let res;
    try {
      res = await fetch(`/api/keys/${keyId}/reveal`, { method: "POST" });
    } catch {
      notify.error("Gagal menampilkan key — jaringan error");
      return null;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.key) {
      notify.error(data.error || "Gagal menampilkan key");
      return null;
    }
    setRevealedKeys(prev => ({ ...prev, [keyId]: data.key }));
    return data.key;
  };
  const copyKey = async (keyId) => {
    const raw = await revealKey(keyId);
    if (raw) copy(raw, keyId);
  };
  const toggleKeyVisibility = async (keyId) => {
    if (!visibleKeys.has(keyId) && !(await revealKey(keyId))) return;
    setVisibleKeys(prev => {
      const next = new Set(prev);
      if (next.has(keyId)) next.delete(keyId);
      else next.add(keyId);
      return next;
    });
  };

  // Key list search/filter (resellers with many keys): name substring +
  // active / paused / expired / expiring-soon (<7 days) buckets.
  const EXPIRING_SOON_MS = 7 * 24 * 3600 * 1000;
  const keyExpiryState = (key) => {
    if (!key.expiresAt) return null;
    const t = new Date(key.expiresAt).getTime();
    if (!Number.isFinite(t)) return null;
    if (t <= Date.now()) return "expired";
    if (t - Date.now() <= EXPIRING_SOON_MS) return "expiring";
    return "ok";
  };
  // Usage line under the key name, per the key's own setting: token
  // quota first, then RPD, then daily spend cap. Label is always
  // used/limit (100/10000), or used/unlimited when no limit is set.
  const keyUsage = (key) => {
    const today = Number(key.limitsUsage?.requestsToday ?? 0) || 0;
    if (key.quota?.enabled && Number(key.quota?.limit) > 0) {
      const used = Number(key.quotaUsed) || 0;
      return { pct: used / Number(key.quota.limit), label: `${Math.round(used)}/${Math.round(Number(key.quota.limit))}` };
    }
    if (Number(key.limits?.rpd) > 0) {
      return { pct: today / Number(key.limits.rpd), label: `${Math.round(today)}/${Math.round(Number(key.limits.rpd))}` };
    }
    if (Number(key.dailyCapUsd) > 0) {
      const spent = Number(key.dailySpentUsd) || 0;
      return { pct: spent / Number(key.dailyCapUsd), label: `$${spent.toFixed(2)}/$${Number(key.dailyCapUsd).toFixed(2)}` };
    }
    return { pct: null, label: `${Math.round(today)}/unlimited` };
  };
  const filteredKeys = keys.filter((key) => {
    const q = keySearch.trim().toLowerCase();
    if (q && ![key.name, key.keyMasked, key.id].some((v) => (v || "").toLowerCase().includes(q))) return false;
    if (keyFilter === "active") return key.isActive !== false && keyExpiryState(key) !== "expired";
    if (keyFilter === "paused") return key.isActive === false;
    if (keyFilter === "expired") return keyExpiryState(key) === "expired";
    if (keyFilter === "expiring") return keyExpiryState(key) === "expiring";
    return true;
  });

  const [baseUrl, setBaseUrl] = useState("/v1");

  // First-request model: the first no-auth free model the server actually
  // lists, so the snippet never names a dead id. Prefixes come from the
  // registry (a provider publishes under its UI alias — opencode lists as
  // oc/*), hidden lanes excluded. Falls back to the static OpenCode
  // free-lane id when /v1/models is unreachable.
  const [firstFreeModel, setFirstFreeModel] = useState("opencode/muse-spark-1.3-contributor-free");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const prefixes = new Set();
        for (const p of Object.values(FREE_PROVIDERS || {})) {
          if (!p?.noAuth || p.hidden) continue;
          if (p.alias) prefixes.add(`${p.alias}/`);
          if (p.id) prefixes.add(`${p.id}/`);
        }
        const res = await fetch("/v1/models", { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        const ids = Array.isArray(data?.data) ? data.data.map((m) => m?.id).filter(Boolean) : [];
        const free = ids.find((id) => typeof id === "string" && [...prefixes].some((pre) => id.startsWith(pre)));
        if (!cancelled && free) setFirstFreeModel(free);
      } catch { /* keep the static fallback */ }
    })();
    return () => { cancelled = true; };
  }, []);

  const apiOrigin = baseUrl.startsWith("http") ? baseUrl.replace(/\/v1$/, "") : "";

  const firstRequestSnippet = (key) => [
    `curl ${apiOrigin}/v1/chat/completions \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "Authorization: Bearer ${key}" \\`,
    `  -d '{"model": "${firstFreeModel}", "messages": [{"role": "user", "content": "Hello!"}]}'`,
  ].join("\n");

  // Hydration fix: Only access window on client side
  useEffect(() => {
    if (typeof window !== "undefined") {
      setBaseUrl(`${window.location.origin}/v1`);
    }
  }, []);

  if (loading) {
    return (
      <div className="flex flex-col gap-8">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  const currentEndpoint = baseUrl;

  return (
    <div className="flex flex-col gap-8">
      {/* Endpoint Card */}
      <Card>
        <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">api</span>
          API Endpoint
        </h2>

        {/* Endpoint rows */}
        <div className="flex flex-col gap-2">
          {/* Local */}
          <EndpointRow
            label="Local"
            url={currentEndpoint}
            copyId="local_url"
            copied={copied}
            onCopy={copy}
          />
          {/* Cloudflare Tunnel */}
          <div className="flex items-center gap-2">
            <span className={`text-[11px] font-mono px-1 py-0.5 rounded shrink-0 min-w-[60px] sm:min-w-[88px] sm:px-1.5 sm:text-xs text-center ${
              tunnelEnabled ? "bg-primary/10 text-primary" : "bg-surface-2 text-text-muted"
            }`}>Tunnel</span>
            {tunnelEnabled && !tunnelLoading && tunnelReachable ? (
              <>
                <Input value={`${tunnelPublicUrl || tunnelUrl}/v1`} readOnly className="min-w-0 flex-1 [&_input]:px-2 [&_input]:text-[10.5px] sm:[&_input]:px-3 sm:[&_input]:text-sm" inputClassName="font-mono" />
                <button
                  onClick={() => copy(`${tunnelPublicUrl || tunnelUrl}/v1`, "tunnel_url")}
                  className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded text-text-muted hover:text-primary transition-colors shrink-0"
                >
                  <span className="material-symbols-outlined text-[18px]">{copied === "tunnel_url" ? "check" : "content_copy"}</span>
                </button>
                <button
                  onClick={() => setShowDisableTunnelModal(true)}
                  className="p-2 hover:bg-red-500/10 rounded text-red-500 transition-colors shrink-0"
                  title="Disable Tunnel"
                >
                  <span className="material-symbols-outlined text-[18px]">power_settings_new</span>
                </button>
              </>
            ) : tunnelEnabled && !tunnelLoading && !tunnelReachable ? (
              <>
                <div className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-500/5 text-sm text-amber-600 dark:text-amber-400">
                  <span className="material-symbols-outlined animate-spin text-sm">progress_activity</span>
                  {tunnelEverReachable ? "Tunnel reconnecting..." : "Tunnel checking..."}
                </div>
                <button
                  onClick={() => setShowDisableTunnelModal(true)}
                  className="p-2 hover:bg-red-500/10 rounded text-red-500 transition-colors shrink-0"
                  title="Disable Tunnel"
                >
                  <span className="material-symbols-outlined text-[18px]">power_settings_new</span>
                </button>
              </>
            ) : tunnelLoading ? (
              <>
                <div className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded border border-border bg-input text-sm text-text-muted">
                  <span className="material-symbols-outlined animate-spin text-sm">progress_activity</span>
                  {tunnelProgress || "Creating tunnel..."}
                </div>
                <button
                  onClick={() => { setTunnelLoading(false); setTunnelProgress(""); }}
                  className="p-2 hover:bg-red-500/10 rounded text-red-500 transition-colors shrink-0"
                  title="Stop"
                >
                  <span className="material-symbols-outlined text-[18px]">power_settings_new</span>
                </button>
              </>
            ) : tunnelStatus?.type === "error" ? (
              <>
                <div className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded border border-red-300 dark:border-red-800 bg-red-500/5 text-sm text-red-600 dark:text-red-400">
                  <span className="material-symbols-outlined text-sm">error</span>
                  {tunnelStatus.message}
                </div>
                <Button size="sm" icon="cloud_upload" onClick={() => setShowEnableTunnelModal(true)}>Enable</Button>
              </>
            ) : tunnelChecking ? (
              <>
                <div className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded border border-border bg-input text-sm text-text-muted">
                  <span className="material-symbols-outlined animate-spin text-sm">progress_activity</span>
                  Checking...
                </div>
                <button
                  onClick={() => setTunnelChecking(false)}
                  className="p-2 hover:bg-red-500/10 rounded text-red-500 transition-colors shrink-0"
                  title="Stop"
                >
                  <span className="material-symbols-outlined text-[18px]">power_settings_new</span>
                </button>
              </>
            ) : (
              <Button
                size="sm"
                icon="cloud_upload"
                onClick={() => {
                  if (isLoginUnsafe) {
                    setTunnelStatus({ type: "error", message: `Security required: ${unsafeReason}` });
                    return;
                  }
                  if (!requireApiKey) {
                    setTunnelStatus({ type: "error", message: "Security required: Enable \"Require API key\" before activating the tunnel." });
                    return;
                  }
                  setShowEnableTunnelModal(true);
                }}
              >
                Enable
              </Button>
            )}
          </div>
          {/* Tailscale */}
          <div className="flex items-center gap-2">
            <span className={`text-[11px] font-mono px-1 py-0.5 rounded shrink-0 min-w-[60px] sm:min-w-[88px] sm:px-1.5 sm:text-xs text-center ${
              tsEnabled ? "bg-primary/10 text-primary" : "bg-surface-2 text-text-muted"
            }`}>Tailscale</span>
            {tsEnabled && !tsLoading && tsReachable ? (
              <>
                <Input value={`${tsUrl}/v1`} readOnly className="min-w-0 flex-1 [&_input]:px-2 [&_input]:text-[10.5px] sm:[&_input]:px-3 sm:[&_input]:text-sm" inputClassName="font-mono" />
                <button
                  onClick={() => copy(`${tsUrl}/v1`, "ts_url")}
                  className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded text-text-muted hover:text-primary transition-colors shrink-0"
                >
                  <span className="material-symbols-outlined text-[18px]">{copied === "ts_url" ? "check" : "content_copy"}</span>
                </button>
                <button
                  onClick={() => setShowDisableTsModal(true)}
                  className="p-2 hover:bg-red-500/10 rounded text-red-500 transition-colors shrink-0"
                  title="Disable Tailscale"
                >
                  <span className="material-symbols-outlined text-[18px]">power_settings_new</span>
                </button>
              </>
            ) : tsEnabled && !tsLoading && !tsReachable ? (
              <>
                <div className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-500/5 text-sm text-amber-600 dark:text-amber-400">
                  <span className="material-symbols-outlined animate-spin text-sm">progress_activity</span>
                  {tsEverReachable ? "Tailscale reconnecting..." : "Tailscale checking..."}
                </div>
                <button
                  onClick={() => setShowDisableTsModal(true)}
                  className="p-2 hover:bg-red-500/10 rounded text-red-500 transition-colors shrink-0"
                  title="Disable Tailscale"
                >
                  <span className="material-symbols-outlined text-[18px]">power_settings_new</span>
                </button>
              </>
            ) : (tsLoading || tsConnecting) ? (
              <>
                <div className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded border border-border bg-input text-sm text-text-muted">
                  <span className="material-symbols-outlined animate-spin text-sm">progress_activity</span>
                  {tsProgress || "Connecting..."}
                </div>
                {tsAuthUrl && (
                  <Button
                    size="sm"
                    icon="open_in_new"
                    onClick={() => window.open(tsAuthUrl, "tailscale_auth", "width=600,height=700,noopener,noreferrer")}
                  >
                    {tsAuthLabel || "Open"}
                  </Button>
                )}
                <button
                  onClick={() => { setTsLoading(false); setTsConnecting(false); setTsProgress(""); clearUserAuth(); }}
                  className="p-2 hover:bg-red-500/10 rounded text-red-500 transition-colors shrink-0"
                  title="Stop"
                >
                  <span className="material-symbols-outlined text-[18px]">power_settings_new</span>
                </button>
              </>
            ) : tsStatus?.type === "error" ? (
              <>
                <div className="flex-1 flex items-center gap-2 px-3 py-1.5 rounded border border-red-300 dark:border-red-800 bg-red-500/5 text-sm text-red-600 dark:text-red-400">
                  <span className="material-symbols-outlined text-sm">error</span>
                  {tsStatus.message}
                </div>
                <Button size="sm" icon="vpn_lock" onClick={handleOpenTsModal}>Enable</Button>
              </>
            ) : (
              <Button
                size="sm"
                icon="vpn_lock"
                onClick={() => {
                  if (isLoginUnsafe) {
                    setTsStatus({ type: "error", message: `Security required: ${unsafeReason}` });
                    return;
                  }
                  handleOpenTsModal();
                }}
                className="bg-linear-to-r from-indigo-500 to-purple-500 hover:from-indigo-600 hover:to-purple-600 text-white!"
              >
                Enable
              </Button>
            )}
          </div>
        </div>

        {/* Pre-enable security gate banner */}
        {isLoginUnsafe && !tunnelEnabled && !tsEnabled && (
          <div className="mt-4">
            <SecurityWarning
              message={unsafeReason}
              action={{ label: "Open settings", href: "/dashboard/profile" }}
            />
          </div>
        )}

        {/* Security warnings when tunnel or tailscale is active */}
        {(tunnelEnabled || tsEnabled) && (
          <div className="mt-4 flex flex-col gap-2">
            {!requireApiKey && (
              <SecurityWarning
                message="Require API key is disabled — your endpoint is publicly accessible without authentication."
                action={{ label: "Enable", href: "#require-api-key" }}
              />
            )}
            {(!requireLogin || !hasPassword) && (
              <SecurityWarning
                message={
                  !requireLogin
                    ? "Require login is disabled — anyone can access your dashboard via tunnel."
                    : "Dashboard uses the default password — change it in Profile settings."
                }
                action={{
                  label: !requireLogin ? "Enable" : "Change password",
                  href: "/dashboard/profile",
                }}
              />
            )}
          </div>
        )}

        {/* Tunnel dashboard access option */}
        {(tunnelEnabled || tsEnabled) && (
          <div className="mt-4 pt-4 border-t border-border flex items-center gap-3">
            <Toggle
              checked={tunnelDashboardAccess}
              onChange={() => handleTunnelDashboardAccess(!tunnelDashboardAccess)}
            />
            <div className="flex items-center gap-1.5">
              <p className="font-medium text-sm">Allow dashboard access via tunnel</p>
              <Tooltip text="When enabled, the dashboard can be accessed through your tunnel or Tailscale URL (login still required). When disabled, dashboard access via tunnel/Tailscale is completely blocked.">
                <span className="material-symbols-outlined text-[14px] text-text-muted cursor-help">help</span>
              </Tooltip>
            </div>
          </div>
        )}
      </Card>

      {/* Try your first request */}
      <Card>
        <h2 className="text-lg font-semibold mb-2 flex items-center gap-2">
          <span className="material-symbols-outlined text-primary">play_arrow</span>
          Try your first request
        </h2>
        <p className="text-sm text-text-muted mb-4">
          No provider setup needed — this uses the free lane, which works with just an API key.
          Replace <code className="font-mono bg-sidebar px-1 rounded">YOUR_API_KEY</code> with your key.
          You can also use the <code className="font-mono bg-sidebar px-1 rounded">free</code> combo as the model.
        </p>
        {apiOrigin ? (
          <div className="flex flex-col gap-2">
            <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-sidebar p-3 font-mono text-[11px] leading-5 text-text-main sm:text-xs">{firstRequestSnippet("YOUR_API_KEY")}</pre>
            <div className="flex justify-end">
              <Button
                variant="secondary"
                size="sm"
                icon={copied === "first_request" ? "check" : "content_copy"}
                onClick={() => copy(firstRequestSnippet("YOUR_API_KEY"), "first_request")}
              >
                {copied === "first_request" ? "Copied!" : "Copy"}
              </Button>
            </div>
          </div>
        ) : null}
      </Card>

      {/* API Keys */}
      <Card id="require-api-key">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <span className="material-symbols-outlined text-primary">vpn_key</span>
            API Keys
            {keys.length > 0 && <span className="text-sm font-normal text-text-muted">{keys.length}</span>}
          </h2>
          <Button icon="add" onClick={() => setShowAddModal(true)}>Create Key</Button>
        </div>

        <div className="mb-3 flex items-center justify-between gap-3 border-b border-border pb-3">
          <p className="text-sm font-medium">
            Require API key
          </p>
          <Toggle checked={requireApiKey} onChange={() => handleRequireApiKey(!requireApiKey)} />
        </div>

        {isRemoteHost && !requireApiKey && (
          <div className="mb-3">
            <SecurityWarning message="Endpoint is exposed without an API key." />
          </div>
        )}

        {keys.length === 0 ? (
          <div className="py-8 text-center">
            <p className="mb-3 text-sm text-text-muted">No API keys yet</p>
            <Button icon="add" onClick={() => setShowAddModal(true)}>Create Key</Button>
          </div>
        ) : (
          <div className="flex flex-col">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-64">
                <span className="material-symbols-outlined pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-text-muted">search</span>
                <input
                  type="text"
                  value={keySearch}
                  onChange={(e) => setKeySearch(e.target.value)}
                  placeholder="Search name or key…"
                  aria-label="Search keys by name or key"
                  className="w-full py-2 pl-10 pr-9 text-sm text-text-main placeholder-text-muted/70 focus:outline-none"
                />
                {keySearch && (
                  <button type="button" onClick={() => setKeySearch("")} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-text-muted hover:text-text-main">
                    <span className="material-symbols-outlined text-[16px]">close</span>
                  </button>
                )}
              </div>
              <select
                value={keyFilter}
                onChange={(e) => setKeyFilter(e.target.value)}
                aria-label="Filter keys"
                className="min-w-0 flex-1 px-3 py-2 text-sm text-text-main sm:flex-none"
              >
                <option value="all">All keys</option>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="expiring">Expiring soon (&lt;7 days)</option>
                <option value="expired">Expired</option>
              </select>
              <label className="flex shrink-0 items-center gap-1.5 text-xs text-text-muted">
                <input
                  type="checkbox"
                  checked={filteredKeys.length > 0 && filteredKeys.every((k) => selectedKeyIds.includes(k.id))}
                  onChange={(e) => setSelectedKeyIds(e.target.checked ? filteredKeys.map((k) => k.id) : [])}
                  className="accent-indigo-500"
                />
                Select all
              </label>
              {selectedKeyIds.length > 0 && (
                <>
                  <span className="text-xs text-text-muted">{selectedKeyIds.length} selected</span>
                  <Button size="sm" variant="outline" onClick={() => setShowBulkModal(true)}>Bulk edit</Button>
                  <button type="button" onClick={() => setSelectedKeyIds([])} className="text-xs text-text-muted hover:text-text-main">Clear</button>
                </>
              )}
              {(keySearch || keyFilter !== "all") && (
                <span className="text-xs text-text-muted">{filteredKeys.length} of {keys.length}</span>
              )}
            </div>
            {filteredKeys.length === 0 && (
              <p className="py-8 text-center text-sm text-text-muted">No keys match.</p>
            )}
            <div className="flex flex-col gap-2">
            {filteredKeys.map((key) => (
              <div
                key={key.id}
                className={`flex flex-col gap-2 rounded-[14px] border border-border-subtle bg-black/[0.02] px-3 py-3 dark:bg-white/[0.02] ${key.isActive === false ? "opacity-60" : ""}`}
              >
                <div className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={selectedKeyIds.includes(key.id)}
                  onChange={() => toggleKeySelect(key.id)}
                  aria-label={`Select ${key.name}`}
                  className="mt-1 shrink-0 accent-indigo-500"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="min-w-0 truncate text-sm font-medium">{key.name}</p>
                    {key.isActive === false && (
                      <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-[11px] font-medium text-orange-500">Paused</span>
                    )}
                    {keyExpiryState(key) === "expiring" && (
                      <span className="rounded-full bg-yellow-500/15 px-2 py-0.5 text-[11px] font-medium text-yellow-600 dark:text-yellow-400">Expiring soon</span>
                    )}
                    {keyExpiryState(key) === "expired" && (
                      <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-500">Expired</span>
                    )}
                    <span className="shrink-0 text-[11px] tabular-nums text-text-muted">
                      {new Date(key.createdAt).toLocaleDateString()}
                      {key.expiresAt && (
                        <span className={keyExpiryState(key) === "expired" ? "text-red-500" : keyExpiryState(key) === "expiring" ? "text-yellow-600 dark:text-yellow-400" : ""}>
                          {" · "}{new Date(key.expiresAt).getTime() <= Date.now() ? "Expired" : "Expires"} {new Date(key.expiresAt).toLocaleDateString()}
                        </span>
                      )}
                    </span>
                  </div>
                  </div>
                <div className="flex shrink-0 items-center gap-1 pt-0.5">
                  <Toggle
                    size="sm"
                    checked={key.isActive ?? true}
                    onChange={(checked) => {
                      if (key.isActive && !checked) {
                        setConfirmState({
                          title: "Pause API Key",
                          message: `Pause API key "${key.name}"?\n\nThis key will stop working immediately but can be resumed later.`,
                          onConfirm: async () => {
                            setConfirmState(null);
                            handleToggleKey(key.id, checked);
                          }
                        });
                      } else {
                        handleToggleKey(key.id, checked);
                      }
                    }}
                    title={key.isActive ? "Pause key" : "Resume key"}
                  />
                  <button
                    onClick={() => openEditModal(key)}
                    className="rounded p-1.5 text-text-muted transition-all hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                    title="Edit key"
                    aria-label="Edit key"
                  >
                    <span className="material-symbols-outlined text-[18px]">edit</span>
                  </button>
                  <button
                    onClick={() => handleDeleteKey(key.id)}
                    className="rounded p-1.5 text-red-500 transition-all hover:bg-red-500/10"
                    title="Delete key"
                    aria-label="Delete key"
                  >
                    <span className="material-symbols-outlined text-[18px]">delete</span>
                  </button>
                </div>
                </div>
                {(() => {
                  const u = keyUsage(key);
                  const pct = u.pct === null ? null : Math.min(100, Math.max(u.pct > 0 ? 2 : 0, u.pct * 100));
                  const color = u.pct !== null && u.pct >= 0.9 ? "bg-red-500" : u.pct !== null && u.pct >= 0.7 ? "bg-yellow-500" : "bg-green-500";
                  return (
                    <div title={u.label}>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                        <div className={`h-full rounded-full ${color}`} style={{ width: pct === null ? "100%" : `${pct}%`, opacity: pct === null ? 0.35 : 1 }} />
                      </div>
                      <div className="mt-1 text-right text-[11px] font-medium leading-none tabular-nums text-text-muted">{u.label}</div>
                    </div>
                  );
                })()}
                <div className="flex w-full min-w-0 items-center gap-1 rounded-lg bg-black/[0.03] py-1 pl-2.5 pr-1 dark:bg-white/[0.03]">
                    <code className={`min-w-0 flex-1 font-mono text-xs leading-relaxed text-text-muted ${visibleKeys.has(key.id) ? "break-all text-text-main" : "truncate"}`}>
                      {visibleKeys.has(key.id) ? (revealedKeys[key.id] || key.keyMasked || "********") : (key.keyMasked || maskKey(key.key))}
                    </code>
                    <button
                      onClick={() => toggleKeyVisibility(key.id)}
                      className="shrink-0 rounded p-1.5 text-text-muted transition-all hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                      title={visibleKeys.has(key.id) ? "Hide key" : "Show key"}
                      aria-label={visibleKeys.has(key.id) ? "Hide key" : "Show key"}
                    >
                      <span className="material-symbols-outlined text-[18px]">{visibleKeys.has(key.id) ? "visibility_off" : "visibility"}</span>
                    </button>
                    <button
                      onClick={() => copyKey(key.id)}
                      className="shrink-0 rounded p-1.5 text-text-muted transition-all hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                      title="Copy key"
                      aria-label="Copy key"
                    >
                      <span className="material-symbols-outlined text-[18px]">{copied === key.id ? "check" : "content_copy"}</span>
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <KeyAccessSummary apiKey={key} />
                </div>
              </div>
            ))}
            </div>
          </div>
        )}
      </Card>

      {/* R11 bulk edit modal — applies to every selected key */}
      <Modal
        isOpen={showBulkModal}
        title={`Bulk edit ${selectedKeyIds.length} key(s)`}
        size="lg"
        onClose={() => setShowBulkModal(false)}
      >
        <div className="flex flex-col gap-4">
          <p className="text-xs text-text-muted">Only filled fields change. Empty fields leave the key&apos;s current value alone. Clearing beats setting when both are chosen for the same field.</p>
          <div className="flex flex-wrap items-end gap-2">
            <Input label="Expiry date" type="date" value={bulkDraft.expiresAt} onChange={(e) => setBulkDraft((d) => ({ ...d, expiresAt: e.target.value }))} />
            <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={bulkDraft.clearExpiry} onChange={(e) => setBulkDraft((d) => ({ ...d, clearExpiry: e.target.checked }))} /> Clear expiry</label>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Input label="Token quota limit" type="number" min="1" value={bulkDraft.quotaLimit} onChange={(e) => setBulkDraft((d) => ({ ...d, quotaLimit: e.target.value }))} placeholder="100000" />
            <Input label="Window (hours)" type="number" min="1" value={bulkDraft.quotaWindow} onChange={(e) => setBulkDraft((d) => ({ ...d, quotaWindow: e.target.value }))} />
            <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={bulkDraft.clearQuota} onChange={(e) => setBulkDraft((d) => ({ ...d, clearQuota: e.target.checked }))} /> Clear quota</label>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Input label="TPM limit" type="number" min="1" value={bulkDraft.tpm} onChange={(e) => setBulkDraft((d) => ({ ...d, tpm: e.target.value }))} placeholder="e.g. 60000" />
            <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={bulkDraft.clearTpm} onChange={(e) => setBulkDraft((d) => ({ ...d, clearTpm: e.target.checked }))} /> Clear limits</label>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Input label="Daily spend cap (USD)" type="number" min="0" step="0.01" value={bulkDraft.dailyCapUsd} onChange={(e) => setBulkDraft((d) => ({ ...d, dailyCapUsd: e.target.value }))} placeholder="e.g. 5" />
            <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={bulkDraft.clearDailyCap} onChange={(e) => setBulkDraft((d) => ({ ...d, clearDailyCap: e.target.checked }))} /> Clear daily cap</label>
          </div>
          <Input label="Model policy — allowed combos/models (comma-separated)" value={bulkDraft.allowText} onChange={(e) => setBulkDraft((d) => ({ ...d, allowText: e.target.value }))} placeholder="combo-a, dahl/deepseek-ai/DeepSeek-V4-Flash-0731" />
          <label className="flex flex-col gap-1 text-xs text-text-muted">Active
            <select value={bulkDraft.active} onChange={(e) => setBulkDraft((d) => ({ ...d, active: e.target.value }))} className="rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-main">
              <option value="">Leave unchanged</option>
              <option value="pause">Pause all selected</option>
              <option value="resume">Resume all selected</option>
            </select>
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowBulkModal(false)}>Cancel</Button>
            <Button onClick={applyBulkEdit} disabled={bulkBusy}>{bulkBusy ? "Applying…" : "Apply to selected"}</Button>
          </div>
        </div>
      </Modal>

      {/* Add Key Modal */}
      <Modal
        isOpen={showAddModal}
        title="Create API Key"
        size="lg"
        onClose={closeAddModal}
      >
        <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-0.5">
          <Input
            label="Key Name"
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            placeholder="Production Key"
          />
          <div>
            <Input
              label="Key Prefix"
              value={newKeyDraft.prefix}
              onChange={(e) => setNewKeyDraft((d) => ({ ...d, prefix: e.target.value }))}
              placeholder="sk"
            />
            <span className="mt-0.5 block text-[11px] text-text-muted">Ganti dengan inisial/brand kamu, huruf angka - _ saja, default sk.</span>
          </div>
          <div>
            <Input
              label="Custom Key"
              value={newKeyDraft.customKey}
              onChange={(e) => setNewKeyDraft((d) => ({ ...d, customKey: e.target.value }))}
              placeholder="vio-key-saya-keren"
            />
            <span className="mt-0.5 block text-[11px] text-text-muted">Min. 12 karakter · huruf, angka, - _</span>
          </div>

          {/* 9Router Pro: optional settings, applied at creation */}
          <div className="border-t border-border-subtle pt-3">
            <div className="flex items-baseline gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">Key settings</span>
              <span className="text-[10px] font-medium uppercase tracking-wider text-text-subtle">Optional</span>
            </div>

            {/* Restrict access */}
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-sm text-text-main">Restrict access</span>
              <Toggle
                size="sm"
                checked={newKeyDraft.restricted}
                onChange={(checked) => setNewKeyDraft((d) => ({ ...d, restricted: checked }))}
              />
            </div>
            {newKeyDraft.restricted && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {newKeyDraft.allow.length === 0 && (
                  <span className="text-xs text-orange-500">Nothing added yet — this key will be able to call nothing.</span>
                )}
                {newKeyDraft.allow.map((entry) => (
                  <span key={entry} className="flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 py-0.5 pl-2.5 pr-1.5 font-mono text-xs text-text-main">
                    {entry}
                    <button
                      onClick={() => setNewKeyDraft((d) => ({ ...d, allow: d.allow.filter((e) => e !== entry) }))}
                      className="rounded-full p-0.5 text-text-muted transition-colors hover:text-red-500"
                      aria-label={`Remove ${entry}`}
                    >
                      <span className="material-symbols-outlined block leading-none" style={{ fontSize: "12px" }}>close</span>
                    </button>
                  </span>
                ))}
                <button
                  onClick={openCreatePicker}
                  className="flex items-center gap-0.5 rounded-full border border-dashed border-black/15 px-2.5 py-0.5 text-xs font-medium text-primary transition-colors hover:border-primary/50 dark:border-white/15"
                >
                  <span className="material-symbols-outlined leading-none" style={{ fontSize: "14px" }}>add</span>
                  Add combo or model
                </button>
              </div>
            )}

            {/* API key token quota (per-key budget — not provider balances) */}
            <div className="mt-4 flex items-center justify-between gap-3 border-t border-border-subtle pt-3">
              <span className="text-sm text-text-main">API key token quota</span>
              <Toggle
                size="sm"
                checked={newKeyDraft.quotaEnabled}
                onChange={(checked) => setNewKeyDraft((d) => ({ ...d, quotaEnabled: checked }))}
              />
            </div>
            {newKeyDraft.quotaEnabled && (
              <>
              <p className="mt-1 text-[11px] text-text-muted">
                Caps what this key can spend. Provider-side balances live on the{" "}
                <Link href="/dashboard/quota" className="text-primary hover:underline">Provider Quota</Link>{" "}
                page.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min="1"
                  className="w-32 rounded-lg border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                  value={newKeyDraft.quotaLimit}
                  onChange={(e) => setNewKeyDraft((d) => ({ ...d, quotaLimit: e.target.value }))}
                  placeholder="100000"
                />
                <span className="text-xs text-text-muted">tokens per</span>
                <select
                  className="rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                  value={newKeyDraft.quotaWindow}
                  onChange={(e) => setNewKeyDraft((d) => ({ ...d, quotaWindow: Number(e.target.value) }))}
                >
                  <option value={24}>24 hours</option>
                  <option value={168}>7 days</option>
                  <option value={720}>30 days</option>
                </select>
              </div>
              {!(parseInt(newKeyDraft.quotaLimit, 10) > 0) && (
                <p className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                  Enter a positive number of tokens — an empty, zero, or invalid
                  value is ignored and the key is created without a quota.
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs text-text-muted">Max spend $</span>
                <input
                  type="number"
                  min="0.01"
                  step="any"
                  className="w-24 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                  value={newKeyDraft.quotaCostLimit}
                  onChange={(e) => setNewKeyDraft((d) => ({ ...d, quotaCostLimit: e.target.value }))}
                  placeholder="No cap"
                />
                <span className="text-xs text-text-muted">USD</span>
              </div>
              </>
            )}

            {/* Limit per model — same rows as Edit key */}
            <div className="mt-4 border-t border-border-subtle pt-3">
              <span className="text-sm text-text-main">Limit per model</span>
              <ModelQuotaRows value={newKeyDraft.modelQuotas} onChange={(rows) => setNewKeyDraft((d) => ({ ...d, modelQuotas: rows }))} />
            </div>

            {/* Fold — same toggle as Edit key */}
            <div className="mt-4 border-t border-border-subtle pt-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm text-text-main">Fold — hemat token output gede</span>
                <Toggle size="sm" checked={newKeyDraft.foldEnabled} onChange={(checked) => setNewKeyDraft((d) => ({ ...d, foldEnabled: checked }))} />
              </div>
              <p className="mt-1 text-xs text-text-muted">Log/tool di atas 12k jadi ringkasan. Error tetap kelihatan.</p>
            </div>

            {/* Expiry */}
            <div className="mt-4 border-t border-border-subtle pt-3">
              <span className="text-sm text-text-main">Expiry</span>
                            <input
                type="date"
                className="mt-2 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                value={newKeyDraft.expiresAt}
                onChange={(e) => setNewKeyDraft((d) => ({ ...d, expiresAt: e.target.value }))}
              />
            </div>

            {/* Key limits */}
            <div className="mt-4 border-t border-border-subtle pt-3">
              <span className="text-sm text-text-main">Key limits</span>
                            <div className="mt-2">
                <LimitScopePicker
                  scope={newKeyDraft.limits.scope}
                  onChange={(scope) => setNewKeyDraft((d) => ({ ...d, limits: { ...d.limits, scope } }))}
                />
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {[
                  { field: "rpm", label: "Requests / min" },
                  { field: "tpm", label: "Tokens / min" },
                  { field: "rph", label: "Requests / hour" },
                  { field: "rpd", label: "Requests / day" },
                  { field: "maxConcurrent", label: "Max concurrent" },
                ].map(({ field, label }) => (
                  <label key={field} className="block">
                    <span className="mb-1 block text-[11px] text-text-muted">{label}</span>
                    <input
                      type="number"
                      min="1"
                      className="w-full rounded-lg border border-border bg-bg px-2.5 py-1.5 font-mono text-xs text-text-main outline-none transition-colors focus:border-brand-500"
                      value={newKeyDraft.limits[field]}
                      onChange={(e) => setNewKeyDraft((d) => ({ ...d, limits: { ...d.limits, [field]: e.target.value } }))}
                      placeholder="Unlimited"
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="flex gap-2">
            <Button onClick={handleCreateKey} fullWidth disabled={!newKeyName.trim()}>
              Create
            </Button>
            <Button onClick={closeAddModal} variant="ghost" fullWidth>
              Cancel
            </Button>
          </div>
        </div>
        {createPickerOpen && (
          <ModelSelectModal
            isOpen={createPickerOpen}
            onClose={() => setCreatePickerOpen(false)}
            onSelect={(model) => {
              const value = model?.value;
              if (value) {
                setNewKeyDraft((d) => (d.allow.some((e) => e.toLowerCase() === value.toLowerCase()) ? d : { ...d, allow: [...d.allow, value] }));
              }
            }}
            onDeselect={(model) => {
              const value = String(model?.value || "");
              setNewKeyDraft((d) => ({ ...d, allow: d.allow.filter((e) => e.toLowerCase() !== value.toLowerCase()) }));
            }}
            activeProviders={createPickerProviders}
            modelAliases={createPickerAliases}
            title="Allowed for the new key"
            addedModelValues={newKeyDraft.allow}
            closeOnSelect={false}
          />
        )}
      </Modal>

      {/* opt12: unified Edit modal — name, key value (regenerate / custom),
          restrict, quota, limits, expiry in one place, buffered in a draft.
          Nothing is saved until Save, except Regenerate, which is its own
          confirmed action and closes this modal. */}
      <Modal
        isOpen={!!editTarget}
        title={editTarget ? `Edit key "${editDraft?.name?.trim() || editTarget.name}"` : "Edit key"}
        size="lg"
        onClose={closeEditModal}
      >
        {editTarget && editDraft && (
          <div className="flex flex-col gap-4">
            <Input
              label="Name"
              value={editDraft.name}
              onChange={(e) => setEditDraft((d) => ({ ...d, name: e.target.value }))}
            />
            {!editDraft.name.trim() && (
              <span className="-mt-2 block text-[11px] text-red-500">Nama key tidak boleh kosong</span>
            )}
            <div>
              <span className="text-sm text-text-main">Key value</span>
              <code className={`mt-2 block w-full rounded-lg bg-black/5 px-3 py-2.5 font-mono text-xs leading-relaxed dark:bg-white/5 ${visibleKeys.has(editTarget.id) ? "break-all text-text-main" : "truncate text-text-muted"}`}>
                {visibleKeys.has(editTarget.id) ? (revealedKeys[editTarget.id] || editTarget.keyMasked || "********") : (editTarget.keyMasked || maskKey(editTarget.key))}
              </code>
              <div className="mt-1.5 flex w-full items-center justify-end gap-1">
                <button
                  onClick={() => toggleKeyVisibility(editTarget.id)}
                  className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded text-text-muted hover:text-primary transition-all"
                  title={visibleKeys.has(editTarget.id) ? "Hide key" : "Show key"}
                >
                  <span className="material-symbols-outlined text-[14px]">
                    {visibleKeys.has(editTarget.id) ? "visibility_off" : "visibility"}
                  </span>
                </button>
                <button
                  onClick={() => copyKey(editTarget.id)}
                  className="p-2 hover:bg-black/5 dark:hover:bg-white/5 rounded text-text-muted hover:text-primary transition-all"
                >
                  <span className="material-symbols-outlined text-[14px]">
                    {copied === editTarget.id ? "check" : "content_copy"}
                  </span>
                </button>
                <Button size="sm" variant="outline" icon="refresh" onClick={() => handleRegenerateKey(editTarget)}>
                  Regenerate
                </Button>
              </div>
            </div>
            <div>
              <Input
                label="Custom key"
                value={editDraft.customKey}
                onChange={(e) => setEditDraft((d) => ({ ...d, customKey: e.target.value }))}
                placeholder="Kosong = tidak berubah"
              />
              <span className="mt-0.5 block text-[11px] text-text-muted">Min. 12 karakter · huruf, angka, - _</span>
            </div>
            <div className="rounded-lg bg-sidebar/50 p-3 text-xs text-text-muted">
              <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-4">
                <span>Created<br /><span className="text-text-main">{editTarget.createdAt ? new Date(editTarget.createdAt).toLocaleDateString() : "-"}</span></span>
                <span>Status<br /><span className="text-text-main">{editTarget.isActive === false ? "Inactive" : "Active"}</span></span>
                {editTarget.limitsUsage ? (
                  <span>Today<br /><span className="text-text-main">{Number(editTarget.limitsUsage.requestsToday ?? editTarget.limitsUsage.rpdUsed ?? 0).toLocaleString()} requests</span></span>
                ) : null}
                <span>Last used<br /><span className="text-text-main">{editTarget.lastUsedAt ? new Date(editTarget.lastUsedAt).toLocaleString() : "Never"}{editTarget.lastIp ? ` · ${editTarget.lastIp}` : ""}</span></span>
              </div>
              <div className="mt-3 flex items-center gap-2 border-t border-border-subtle pt-3">
                <span className="shrink-0">Daily spend cap (USD)</span>
                <input
                  type="number" min="0" step="0.01" placeholder="No cap"
                  defaultValue={editTarget.dailyCapUsd || ""}
                  className="w-28 rounded bg-black/5 dark:bg-white/5 px-2 py-1 text-xs"
                  onBlur={async (e) => {
                    const v = e.target.value.trim();
                    const res = await fetch("/api/keys/daily-caps", {
                      method: "POST", headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ keyId: editTarget.id, dailyCapUsd: v === "" ? null : Number(v) }),
                    }).catch(() => null);
                    if (res?.ok) notify.success(v === "" ? "Daily cap cleared" : "Daily cap saved");
                    else notify.error("Failed to save daily cap");
                  }}
                />
              </div>
            </div>
            <KeyAccessControls
              apiKey={{ ...editTarget, name: editDraft.name, access: editDraft.access, quota: editDraft.quota, limits: editDraft.limits, expiresAt: editDraft.expiresAt, foldEnabled: editDraft.foldEnabled, modelQuotas: editDraft.modelQuotas }}
              draft
              onDraftChange={(patch) => setEditDraft((d) => ({ ...d, ...patch }))}
            />
            <div className="flex gap-2">
              <Button onClick={handleEditSave} fullWidth disabled={editSaving || !editDraft.name.trim()}>
                {editSaving ? "Saving..." : "Save"}
              </Button>
              <Button onClick={closeEditModal} variant="ghost" fullWidth>Cancel</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Created Key Modal */}
      <Modal
        isOpen={!!createdKey}
        title={createdKeyKind === "regenerated" ? "API Key Regenerated" : createdKeyKind === "updated" ? "API Key Updated" : "API Key Created"}
        onClose={() => { setCreatedKey(null); setCreatedKeyName(""); setCreatedKeyKind("created"); }}
      >
        <div className="flex flex-col gap-4">
          <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
            <p className="text-sm text-yellow-800 dark:text-yellow-200 mb-2 font-medium">
              Save this key now!
            </p>
            <p className="text-sm text-yellow-700 dark:text-yellow-300">
              This is the only time you will see this key. Store it securely.
            </p>
          </div>
          <div className="flex gap-2">
            <Input
              value={createdKey || ""}
              readOnly
              className="flex-1 font-mono text-sm"
            />
            <Button
              variant="secondary"
              icon={copied === "created_key" ? "check" : "content_copy"}
              onClick={() => copy(createdKey, "created_key")}
            >
              {copied === "created_key" ? "Copied!" : "Copy"}
            </Button>
          </div>
          {apiOrigin ? (
            <div>
              <p className="text-sm font-medium mb-1.5">Try your first request</p>
              <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-sidebar p-3 font-mono text-[11px] leading-5 text-text-main sm:text-xs">{firstRequestSnippet(createdKey)}</pre>
              <div className="flex justify-end mt-2">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={copied === "first_request_created" ? "check" : "content_copy"}
                  onClick={() => copy(firstRequestSnippet(createdKey), "first_request_created")}
                >
                  {copied === "first_request_created" ? "Copied!" : "Copy"}
                </Button>
              </div>
            </div>
          ) : null}
          <Button onClick={() => { setCreatedKey(null); setCreatedKeyName(""); setCreatedKeyKind("created"); }} fullWidth>
            Done
          </Button>
        </div>
      </Modal>

      {/* Enable Tunnel Modal */}
      <Modal
        isOpen={showEnableTunnelModal}
        title="Enable Tunnel"
        onClose={() => setShowEnableTunnelModal(false)}
      >
        <div className="flex flex-col gap-4">
          <div className="bg-surface-2 border border-border-subtle rounded-lg p-4">
            <div className="flex items-start gap-3">
              <span className="material-symbols-outlined text-primary">cloud_upload</span>
              <div>
                <p className="text-sm text-text-main font-medium mb-1">
                  Cloudflare Tunnel
                </p>
                <p className="text-sm text-text-muted">
                  Expose your local 9Router to the internet. No port forwarding, no static IP needed. Share endpoint URL with your team or use it in Cursor, Cline, and other AI tools from anywhere.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {TUNNEL_BENEFITS.map((benefit) => (
              <div key={benefit.title} className="flex flex-col items-center text-center p-3 rounded-lg bg-sidebar/50">
                <span className="material-symbols-outlined text-xl text-primary mb-1">{benefit.icon}</span>
                <p className="text-xs font-semibold">{benefit.title}</p>
                <p className="text-xs text-text-muted">{benefit.desc}</p>
              </div>
            ))}
          </div>

          <p className="text-xs text-text-muted">
            Requires outbound port 7844 (TCP/UDP). Connection may take 10-30s.
          </p>

          <div className="flex gap-2">
            <Button onClick={handleEnableTunnel} fullWidth>
              Start Tunnel
            </Button>
            <Button onClick={() => setShowEnableTunnelModal(false)} variant="ghost" fullWidth>Cancel</Button>
          </div>
        </div>
      </Modal>

      {/* Disable Cloudflare Tunnel Modal */}
      <Modal
        isOpen={showDisableTunnelModal}
        title="Disable Tunnel"
        onClose={() => !tunnelLoading && setShowDisableTunnelModal(false)}
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-text-muted">The Cloudflare tunnel will be disconnected. Remote access via tunnel URL will stop working.</p>
          <div className="flex gap-2">
            <Button onClick={handleDisableTunnel} fullWidth disabled={tunnelLoading} variant="danger">
              {tunnelLoading ? "Disabling..." : "Disable"}
            </Button>
            <Button onClick={() => setShowDisableTunnelModal(false)} variant="ghost" fullWidth disabled={tunnelLoading}>Cancel</Button>
          </div>
        </div>
      </Modal>

      {/* Tailscale Modal */}
      <Modal
        isOpen={showTsModal}
        title="Tailscale Funnel"
        onClose={() => { if (!tsInstalling) { setShowTsModal(false); setTsSudoPassword(""); setTsStatus(null); } }}
      >
        <div className="flex flex-col gap-4">
          {/* Checking state */}
          {tsInstalled === null && (
            <p className="text-sm text-text-muted flex items-center gap-2">
              <span className="material-symbols-outlined animate-spin text-sm">progress_activity</span>
              Checking...
            </p>
          )}

          {/* Not installed */}
          {tsInstalled === false && !tsInstalling && (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-text-muted">Tailscale is not installed. Install it to enable Funnel.</p>
              <div className="flex gap-2">
                <Button onClick={handleInstallTailscale} fullWidth>
                  Install Tailscale
                </Button>
                <Button onClick={() => setShowTsModal(false)} variant="ghost" fullWidth>Cancel</Button>
              </div>
            </div>
          )}

          {/* Installing with progress log */}
          {tsInstalling && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2 text-sm text-text-muted">
                <span className="material-symbols-outlined animate-spin text-sm">progress_activity</span>
                Installing Tailscale...
              </div>
              {tsInstallLog.length > 0 && (
                <div ref={tsLogRef} className="neu-inset rounded p-2 max-h-40 overflow-y-auto font-mono text-xs text-text-muted">
                  {tsInstallLog.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Installed: show Connect button */}
          {tsInstalled === true && !tsInstalling && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2 text-sm text-green-600 dark:text-green-400">
                <span className="material-symbols-outlined text-[16px]">check_circle</span>
                Tailscale installed
              </div>
              <div className="flex gap-2">
                <Button
                  onClick={() => handleConnectTailscale()}
                  fullWidth
                >
                  Connect
                </Button>
                <Button onClick={() => setShowTsModal(false)} variant="ghost" fullWidth>Cancel</Button>
              </div>
            </div>
          )}

          {tsStatus && <StatusAlert status={tsStatus} />}
        </div>
      </Modal>

      {/* Disable Tailscale Modal */}
      <Modal
        isOpen={showDisableTsModal}
        title="Disable Tailscale"
        onClose={() => !tsLoading && setShowDisableTsModal(false)}
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-text-muted">Tailscale Funnel will be stopped. Remote access via Tailscale URL will stop working.</p>
          <div className="flex gap-2">
            <Button onClick={handleDisableTailscale} fullWidth disabled={tsLoading} variant="danger">
              {tsLoading ? "Disabling..." : "Disable"}
            </Button>
            <Button onClick={() => setShowDisableTsModal(false)} variant="ghost" fullWidth disabled={tsLoading}>Cancel</Button>
          </div>
        </div>
      </Modal>

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={!!confirmState}
        onClose={() => setConfirmState(null)}
        onConfirm={confirmState?.onConfirm}
        title={confirmState?.title || "Confirm"}
        message={confirmState?.message}
        variant="danger"
      />
    </div>
  );
}


APIPageClient.propTypes = {
  machineId: PropTypes.string.isRequired,
};
