"use client";

import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { Badge, Button, Card, CardSkeleton, Input, Modal, Toggle, ConfirmModal, SegmentedControl } from "@/shared/components";
import { errorText } from "@/shared/utils/errorText";
import Pagination from "@/shared/components/Pagination";
import { useNotificationStore } from "@/store/notificationStore";
import { filterProxyPools } from "@/shared/utils/proxyPoolSelection";

function getStatusVariant(status) {
  if (status === "active") return "success";
  if (status === "error") return "error";
  return "default";
}

function formatDateTime(value) {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Never";
  return date.toLocaleString();
}

function normalizeFormData(data = {}) {
  return {
    name: data.name || "",
    proxyUrl: data.proxyUrl || "",
    noProxy: data.noProxy || "",
    isActive: data.isActive !== false,
    strictProxy: data.strictProxy === true,
  };
}

export default function ProxyPoolsPage() {
  const [proxyPools, setProxyPools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showFormModal, setShowFormModal] = useState(false);
  const [showBatchImportModal, setShowBatchImportModal] = useState(false);
  const [showVercelModal, setShowVercelModal] = useState(false);
  const [showCloudflareModal, setShowCloudflareModal] = useState(false);
  const [showDenoModal, setShowDenoModal] = useState(false);
  const [showNetlifyModal, setShowNetlifyModal] = useState(false);
  const [showRelayMenu, setShowRelayMenu] = useState(false);
  const [editingProxyPool, setEditingProxyPool] = useState(null);
  const [formData, setFormData] = useState(normalizeFormData());
  const [batchImportText, setBatchImportText] = useState("");
  const [batchFileInfo, setBatchFileInfo] = useState(null); // { filesCount, linesCount } after a .txt upload
  const [batchFileError, setBatchFileError] = useState("");
  const [isBatchDragging, setIsBatchDragging] = useState(false);
  const batchFileInputRef = useRef(null);
  const [vercelForm, setVercelForm] = useState({ vercelToken: "", projectName: "vercel-relay" });
  const [cloudflareForm, setCloudflareForm] = useState({ accountId: "", apiToken: "", projectName: "cloudflare-relay" });
  const [denoForm, setDenoForm] = useState({ denoToken: "", orgDomain: "", projectName: "" });
  const [netlifyForm, setNetlifyForm] = useState({ netlifyToken: "", projectName: "netlify-relay" });
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [testingId, setTestingId] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [total, setTotal] = useState(0);
  const [activeCount, setActiveCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [healthChecking, setHealthChecking] = useState(false);
  const [healthProgress, setHealthProgress] = useState({ current: 0, total: 0 });
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const relayMenuRef = useRef(null);
  const selectionAnchorRef = useRef(null);
  const fetchSeqRef = useRef(0);
  const notify = useNotificationStore();
  const visiblePools = useMemo(() => filterProxyPools(proxyPools, statusFilter), [proxyPools, statusFilter]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (relayMenuRef.current && !relayMenuRef.current.contains(e.target)) {
        setShowRelayMenu(false);
      }
    };
    if (showRelayMenu) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showRelayMenu]);

  const fetchProxyPools = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    try {
      const params = new URLSearchParams({
        includeUsage: "true",
        page: String(page),
        pageSize: String(pageSize),
      });
      if (appliedSearch) params.set("search", appliedSearch);
      if (statusFilter !== "all") params.set("status", statusFilter);
      const res = await fetch(`/api/proxy-pools?${params}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (seq !== fetchSeqRef.current) return; // a newer fetch superseded this one
      if (!res.ok) {
        notify.error(errorText(data, "Failed to load proxy pools"));
      } else {
        setProxyPools(data.proxyPools || []);
        setTotal(data.total ?? 0);
        setActiveCount(data.activeCount ?? 0);
        setFailedCount(data.failedCount ?? 0);
        // A delete may have emptied the current page: step back to the last
        // non-empty page instead of showing a blank page.
        const totalPages = Math.max(1, Math.ceil((data.total ?? 0) / (data.pageSize || pageSize)));
        if (page > totalPages) setPage(totalPages);
      }
    } catch (error) {
      if (seq === fetchSeqRef.current) notify.error("Failed to load proxy pools");
      console.log("Error fetching proxy pools:", error);
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- notify identity changes per toast; depending on it refetches (and loops on load errors)
  }, [page, pageSize, appliedSearch, statusFilter]);

  useEffect(() => {
    fetchProxyPools();
  }, [fetchProxyPools]);

  // Debounced search: typing only refetches once the user pauses.
  useEffect(() => {
    const t = setTimeout(() => {
      setAppliedSearch(searchQuery.trim());
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const resetForm = () => {
    setEditingProxyPool(null);
    setFormData(normalizeFormData());
  };

  const openCreateModal = () => {
    resetForm();
    setShowFormModal(true);
  };

  const openEditModal = (proxyPool) => {
    setEditingProxyPool(proxyPool);
    setFormData(normalizeFormData(proxyPool));
    setShowFormModal(true);
  };

  const closeFormModal = () => {
    setShowFormModal(false);
    resetForm();
  };

  const handleSave = async () => {
    const payload = {
      name: formData.name.trim(),
      proxyUrl: formData.proxyUrl.trim(),
      noProxy: formData.noProxy.trim(),
      isActive: formData.isActive === true,
      strictProxy: formData.strictProxy === true,
    };

    if (!payload.name || !payload.proxyUrl) return;

    setSaving(true);
    try {
      const isEdit = !!editingProxyPool;
      const res = await fetch(isEdit ? `/api/proxy-pools/${editingProxyPool.id}` : "/api/proxy-pools", {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        await fetchProxyPools();
        closeFormModal();
        notify.success(editingProxyPool ? "Proxy pool updated" : "Proxy pool created");
      } else {
        const data = await res.json();
        notify.error(errorText(data, "Failed to save proxy pool"));
      }
    } catch (error) {
      console.log("Error saving proxy pool:", error);
      notify.error("Failed to save proxy pool");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (proxyPool) => {
    setConfirmState({
      title: "Delete Proxy Pool",
      message: `Delete proxy pool "${proxyPool.name}"?`,
      onConfirm: async () => {
        setConfirmState(null);
        try {
          const res = await fetch(`/api/proxy-pools/${proxyPool.id}`, { method: "DELETE" });
          if (res.ok) {
            setSelectedIds((prev) => prev.filter((id) => id !== proxyPool.id));
            await fetchProxyPools();
            notify.success("Proxy pool deleted");
            return;
          }

          const data = await res.json();
          if (res.status === 409) {
            notify.warning(`Cannot delete: ${data.boundConnectionCount || 0} connection(s) are still using this pool.`);
          } else {
            notify.error(errorText(data, "Failed to delete proxy pool"));
          }
        } catch (error) {
          console.log("Error deleting proxy pool:", error);
          notify.error("Failed to delete proxy pool");
        }
      }
    });
  };

  const handleTest = async (proxyPoolId) => {
    setTestingId(proxyPoolId);
    try {
      const res = await fetch(`/api/proxy-pools/${proxyPoolId}/test`, { method: "POST" });
      const data = await res.json();

      if (!res.ok) {
        notify.error(errorText(data, "Failed to test proxy"));
        return;
      }

      await fetchProxyPools();
      if (data.ok) notify.success("Proxy test passed");
      else notify.warning(`Proxy test failed${data.error ? `: ${String(data.error).slice(0, 200)}` : ""}`);
    } catch (error) {
      console.log("Error testing proxy pool:", error);
      notify.error("Failed to test proxy");
    } finally {
      setTestingId(null);
    }
  };

  const handleToggleActive = async (pool) => {
    const next = !pool.isActive;
    setProxyPools((prev) => prev.map((p) => p.id === pool.id ? { ...p, isActive: next } : p));
    try {
      const res = await fetch(`/api/proxy-pools/${pool.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: next }),
      });
      if (!res.ok) {
        setProxyPools((prev) => prev.map((p) => p.id === pool.id ? { ...p, isActive: pool.isActive } : p));
        notify.error("Failed to update active state");
      }
    } catch (error) {
      console.log("Error toggling active:", error);
      setProxyPools((prev) => prev.map((p) => p.id === pool.id ? { ...p, isActive: pool.isActive } : p));
    }
  };

  const allSelected = proxyPools.length > 0 && proxyPools.every((p) => selectedIds.includes(p.id));
  // Shift-click selects the visible range from the anchor; selections on
  // other pages are preserved (cross-page bulk is a Pro feature).
  const toggleSelect = (id, checked, shiftKey) => {
    const anchorId = selectionAnchorRef.current;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const ids = visiblePools.map((p) => p.id);
      const index = ids.indexOf(id);
      const anchor = shiftKey ? ids.indexOf(anchorId) : -1;
      const range = anchor === -1 || index === -1 ? [id] : ids.slice(Math.min(anchor, index), Math.max(anchor, index) + 1);
      for (const target of range) {
        if (checked) next.add(target);
        else next.delete(target);
      }
      return [...next];
    });
    selectionAnchorRef.current = id;
  };
  // Select-all covers the current page only; cross-page picks stay selected.
  const toggleSelectAll = () => setSelectedIds((prev) => allSelected
    ? prev.filter((id) => !proxyPools.some((p) => p.id === id))
    : [...new Set([...prev, ...proxyPools.map((p) => p.id)])]);
  const clearSelection = () => { setSelectedIds([]); selectionAnchorRef.current = null; };

  const bulkSetActive = async (isActive) => {
    let targets = selectedIds;
    if (targets.length === 0) {
      // "All pools" must still mean all filtered pools, not just this page.
      try {
        const params = new URLSearchParams({ idsOnly: "true" });
        if (appliedSearch) params.set("search", appliedSearch);
        if (statusFilter !== "all") params.set("status", statusFilter);
        const res = await fetch(`/api/proxy-pools?${params}`, { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          notify.error(errorText(data, "Failed to load proxy pools"));
          return;
        }
        targets = data.ids || [];
      } catch {
        notify.error("Failed to load proxy pools");
        return;
      }
    }
    if (targets.length === 0) return;
    setBulkBusy(true);
    try {
      // One bulk request, not one PUT per pool (1000+ sequential requests).
      const res = await fetch("/api/proxy-pools/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: targets, isActive }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify.error(errorText(data, "Failed to update proxy pools"));
        return;
      }
      await fetchProxyPools();
      const changed = data.changed ?? 0;
      notify.success(`${isActive ? "Activated" : "Deactivated"} ${changed}${changed < targets.length ? `, ${targets.length - changed} not found` : ""}`);
    } catch {
      notify.error("Failed to update proxy pools");
    } finally {
      setBulkBusy(false);
    }
  };

  const bulkDelete = async () => {
    if (selectedIds.length === 0) return;
    setConfirmState({
      title: "Delete Proxy Pools",
      message: `Delete ${selectedIds.length} proxy pool(s)? Pools still bound to a connection are kept.`,
      onConfirm: async () => {
        setConfirmState(null);
        setBulkBusy(true);
        try {
          const res = await fetch("/api/proxy-pools/bulk", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: selectedIds, delete: true }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            notify.error(errorText(data, "Failed to delete proxy pools"));
            return;
          }
          await fetchProxyPools();
          clearSelection();
          notify.success(`Deleted ${data.deleted ?? 0}${data.skippedBound ? `, ${data.skippedBound} bound (kept)` : ""}`);
        } catch {
          notify.error("Failed to delete proxy pools");
        } finally {
          setBulkBusy(false);
        }
      }
    });
  };

  const healthPollRef = useRef(null);
  const healthSummaryForRef = useRef(null);

  const stopHealthPolling = () => {
    if (healthPollRef.current) {
      clearInterval(healthPollRef.current);
      healthPollRef.current = null;
    }
  };

  const runDeleteFailed = useCallback(async () => {
    setBulkBusy(true);
    try {
      const res = await fetch("/api/proxy-pools/delete-failed", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        notify.error(errorText(data, "Failed to delete failed proxies"));
        return;
      }
      await fetchProxyPools();
      clearSelection();
      notify.success(`Deleted ${data.deleted} failed proxies${data.skippedBound ? `, ${data.skippedBound} kept (still bound)` : ""}`);
    } catch {
      notify.error("Failed to delete failed proxies");
    } finally {
      setBulkBusy(false);
    }
  }, [fetchProxyPools, notify]);

  const confirmDeleteFailed = useCallback((count, message) => {
    setConfirmState({
      title: "Delete Failed Proxies",
      message,
      onConfirm: async () => {
        setConfirmState(null);
        await runDeleteFailed();
      },
    });
  }, [runDeleteFailed]);

  const watchHealthJob = useCallback(() => {
    stopHealthPolling();
    let pollErrors = 0;
    healthPollRef.current = setInterval(async () => {
      try {
        const res = await fetch("/api/proxy-pools/test-all", { cache: "no-store" });
        const state = await res.json();
        pollErrors = 0;
        setHealthProgress({ current: state.done || 0, total: state.total || 0 });
        if (!state.running) {
          stopHealthPolling();
          setHealthChecking(false);
          await fetchProxyPools();
          if (state.finishedAt && healthSummaryForRef.current !== state.finishedAt) {
            healthSummaryForRef.current = state.finishedAt;
            if (state.failed > 0) {
              confirmDeleteFailed(
                state.failed,
                `Health check done. Alive: ${state.passed}, Dead: ${state.failed}.\n\nDelete the ${state.failed} dead proxies? Pools still bound to a connection are kept.`
              );
            } else {
              notify.success(`Health check done. Alive: ${state.passed}, Dead: 0`);
            }
          }
        }
      } catch {
        // One dropped poll (phone network) must not abandon a job that is
        // still running server-side; give up only after repeated failures.
        pollErrors += 1;
        if (pollErrors >= 3) {
          stopHealthPolling();
          setHealthChecking(false);
          notify.error("Lost track of the health check; refresh to see results");
        }
      }
    }, 2000);
  }, [fetchProxyPools, notify, confirmDeleteFailed]);

  // Server-side health check: one POST starts a background job on the server
  // (selected pools when a selection exists, otherwise every pool) and the
  // page polls its progress. A test only records testStatus/lastError; it
  // never flips the operator's manual active toggle.
  const handleHealthCheck = async () => {
    if (total === 0) return;
    try {
      const res = await fetch("/api/proxy-pools/test-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selectedIds.length > 0 ? { ids: selectedIds } : {}),
      });
      const state = await res.json();
      if (!res.ok) {
        notify.error(errorText(state, "Failed to start health check"));
        return;
      }
      if (!state.running && (state.total || 0) === 0) {
        notify.warning("No proxy pools matched the health check");
        return;
      }
      setHealthChecking(true);
      setHealthProgress({ current: state.done || 0, total: state.total || 0 });
      watchHealthJob();
    } catch {
      notify.error("Failed to start health check");
    }
  };

  const handleDeleteFailed = () => {
    const count = failedCount;
    if (count === 0) return;
    confirmDeleteFailed(count, `Delete ${count} proxies that failed their last test? Pools still bound to a connection are kept.`);
  };

  const runDeleteAll = useCallback(async () => {
    setBulkBusy(true);
    try {
      const res = await fetch("/api/proxy-pools/delete-all", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        notify.error(errorText(data, "Failed to delete all proxies"));
        return;
      }
      await fetchProxyPools();
      clearSelection();
      notify.success(`Deleted ${data.deletedPools} proxy pools, ${data.unpinnedConnections} connection(s) switched to DIRECT`);
    } catch {
      notify.error("Failed to delete all proxies");
    } finally {
      setBulkBusy(false);
    }
  }, [fetchProxyPools, notify]);

  // Delete-all confirm: fetch the live counts first (pools + bound
  // connections) so the modal states exactly what will be destroyed.
  // idsOnly keeps the response light — no pool rows are downloaded.
  const handleDeleteAll = useCallback(async () => {
    if (total === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch("/api/proxy-pools?idsOnly=true&includeUsage=true", { cache: "no-store" });
      const data = await res.json();
      const poolCount = res.ok ? (data.total ?? 0) : total;
      const boundCount = res.ok ? (data.boundConnectionCount ?? 0) : 0;
      setConfirmState({
        title: "Delete All Proxy Pools",
        message: `Delete all ${poolCount} proxy pool(s)? ${boundCount} connection(s) are currently using a pool and will be switched back to DIRECT (no proxy). This cannot be undone.`,
        confirmText: "Delete all",
        onConfirm: async () => {
          setConfirmState(null);
          await runDeleteAll();
        },
      });
    } catch {
      notify.error("Failed to load proxy counts");
    } finally {
      setBulkBusy(false);
    }
  }, [total, runDeleteAll, notify]);

  // Resume watching if a health-check job is already running (e.g. it was
  // started before a page refresh).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/proxy-pools/test-all", { cache: "no-store" });
        const state = await res.json();
        if (!cancelled && state.running) {
          setHealthChecking(true);
          setHealthProgress({ current: state.done || 0, total: state.total || 0 });
          watchHealthJob();
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
      stopHealthPolling();
    };
  }, [watchHealthJob]);

  // No auto-prune of selectedIds against the current page: pruning here
  // would wipe selections made on other pages. Deleted ids are pruned
  // in their own delete handlers instead.

  const openBatchImportModal = () => {
    setBatchImportText("");
    setBatchFileInfo(null);
    setBatchFileError("");
    setIsBatchDragging(false);
    setShowBatchImportModal(true);
  };

  const closeBatchImportModal = () => {
    if (importing) return;
    setShowBatchImportModal(false);
  };

  // File import for batch proxies: same lines as paste, read from .txt
  // files instead (pasting thousands of lines is painful). Content lands
  // in the textarea so the existing import path handles it unchanged.
  const processBatchFiles = async (files) => {
    if (!files || files.length === 0) return;
    setBatchFileError("");
    const txtFiles = Array.from(files).filter(
      (file) => file.name.endsWith(".txt") || file.type === "text/plain" || file.type === ""
    );
    if (txtFiles.length === 0) {
      setBatchFileError("Please select valid .txt files");
      return;
    }
    const totalBytes = txtFiles.reduce((sum, file) => sum + (file.size || 0), 0);
    if (totalBytes > 5_000_000) {
      setBatchFileError("Files too large (max 5 MB total)");
      return;
    }
    try {
      const parts = [];
      for (const file of txtFiles) {
        const text = (await file.text()).replace(/\r\n/g, "\n").replace(/\n+$/, "");
        if (text.trim()) parts.push(text);
      }
      const combined = parts.join("\n");
      const linesCount = combined.split("\n").filter((line) => line.trim()).length;
      if (linesCount === 0) {
        setBatchFileError("No proxies found in selected files");
        return;
      }
      setBatchImportText(combined);
      setBatchFileInfo({ filesCount: txtFiles.length, linesCount });
    } catch (err) {
      setBatchFileError(`Error reading files: ${err.message}`);
    }
  };

  const handleBatchFileInputChange = (e) => {
    processBatchFiles(e.target.files);
    if (e.target) e.target.value = "";
  };

  const handleBatchDragOver = (e) => {
    e.preventDefault();
    setIsBatchDragging(true);
  };

  const handleBatchDragLeave = (e) => {
    e.preventDefault();
    setIsBatchDragging(false);
  };

  const handleBatchDrop = (e) => {
    e.preventDefault();
    setIsBatchDragging(false);
    processBatchFiles(e.dataTransfer.files);
  };

  const openVercelModal = () => {
    setVercelForm({ vercelToken: "", projectName: "vercel-relay" });
    setShowVercelModal(true);
  };

  const closeVercelModal = () => {
    if (deploying) return;
    setShowVercelModal(false);
  };

  const openCloudflareModal = () => {
    setCloudflareForm({ accountId: "", apiToken: "", projectName: "cloudflare-relay" });
    setShowCloudflareModal(true);
  };

  const closeCloudflareModal = () => {
    if (deploying) return;
    setShowCloudflareModal(false);
  };

  const openDenoModal = () => {
    setDenoForm({ denoToken: "", orgDomain: "", projectName: "" });
    setShowDenoModal(true);
  };

  const closeDenoModal = () => {
    if (deploying) return;
    setShowDenoModal(false);
  };

  const openNetlifyModal = () => {
    setNetlifyForm({ netlifyToken: "", projectName: "netlify-relay" });
    setShowNetlifyModal(true);
  };

  const closeNetlifyModal = () => {
    if (deploying) return;
    setShowNetlifyModal(false);
  };

  const handleVercelDeploy = async () => {
    if (!vercelForm.vercelToken.trim()) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/vercel-deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(vercelForm),
      });
      const data = await res.json();
      if (res.ok) {
        await fetchProxyPools();
        setVercelForm({ vercelToken: "", projectName: "vercel-relay" });
        setShowVercelModal(false);
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(errorText(data, "Deploy failed"));
      }
    } catch (error) {
      console.log("Error deploying Vercel relay:", error);
      notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const handleCloudflareDeploy = async () => {
    if (!cloudflareForm.accountId.trim() || !cloudflareForm.apiToken.trim()) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/cloudflare-deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cloudflareForm),
      });
      const data = await res.json();
      if (res.ok) {
        await fetchProxyPools();
        setCloudflareForm({ accountId: "", apiToken: "", projectName: "cloudflare-relay" });
        setShowCloudflareModal(false);
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(errorText(data, "Deploy failed"));
      }
    } catch (error) {
      console.log("Error deploying Cloudflare relay:", error);
      notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const handleDenoDeploy = async () => {
    if (!denoForm.denoToken.trim()) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/deno-deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(denoForm),
      });
      const data = await res.json();
      if (res.ok) {
        await fetchProxyPools();
        setDenoForm({ denoToken: "", orgDomain: "", projectName: "" });
        setShowDenoModal(false);
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(errorText(data, "Deploy failed"));
      }
    } catch (error) {
      console.log("Error deploying Deno relay:", error);
      notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const handleNetlifyDeploy = async () => {
    if (!netlifyForm.netlifyToken.trim()) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/netlify-deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(netlifyForm),
      });
      const data = await res.json();
      if (res.ok) {
        await fetchProxyPools();
        setNetlifyForm({ netlifyToken: "", projectName: "netlify-relay" });
        setShowNetlifyModal(false);
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(errorText(data, "Deploy failed"));
      }
    } catch (error) {
      console.log("Error deploying Netlify relay:", error);
      notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const parseProxyLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return null;

    if (trimmed.includes("://")) {
      const parsed = new URL(trimmed);
      const hostLabel = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
      return {
        proxyUrl: parsed.toString(),
        name: `Imported ${hostLabel}`,
      };
    }

    const parts = trimmed.split(":");
    if (parts.length === 4) {
      const [host, port, username, password] = parts;
      if (!host || !port || !username || !password) {
        throw new Error("Invalid host:port:user:pass format");
      }

      const proxyUrl = `http://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
      const parsed = new URL(proxyUrl);
      return {
        proxyUrl: parsed.toString(),
        name: `Imported ${host}:${port}`,
      };
    }

    throw new Error("Unsupported format");
  };

  const handleBatchImport = async () => {
    const lines = batchImportText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      notify.warning("Please paste at least one proxy line.");
      return;
    }

    const parsedEntries = [];
    const invalidLines = [];

    lines.forEach((line, index) => {
      try {
        const parsed = parseProxyLine(line);
        if (parsed) {
          parsedEntries.push({
            ...parsed,
            lineNumber: index + 1,
          });
        }
      } catch (error) {
        invalidLines.push(`Line ${index + 1}: ${error.message}`);
      }
    });

    if (invalidLines.length > 0) {
      const shown = invalidLines.slice(0, 10).join("\n");
      const more = invalidLines.length > 10 ? `\n…and ${invalidLines.length - 10} more` : "";
      notify.error(`Invalid proxy format:\n${shown}${more}`);
      return;
    }
    if (parsedEntries.length > 5000) {
      notify.error("Too many proxies (max 5000 per import)");
      return;
    }

    setImporting(true);
    try {
      const res = await fetch("/api/proxy-pools/bulk-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: parsedEntries.map((entry) => ({ name: entry.name, proxyUrl: entry.proxyUrl })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify.error(errorText(data, "Batch import failed"));
        return;
      }
      await fetchProxyPools();
      setShowBatchImportModal(false);
      setBatchImportText("");
      setBatchFileInfo(null);
      notify.success(`Batch import completed: Created ${data.created ?? 0}, Skipped ${data.skipped ?? 0}, Failed ${data.failed ?? 0}`);
    } catch (error) {
      console.log("Error batch importing proxies:", error);
      notify.error("Batch import failed");
    } finally {
      setImporting(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-1 sm:gap-6 sm:px-0">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  return (
    // Intentional width (G21): proxy-pool tables + relay controls stay
    // narrower than the default max-w-7xl dashboard width for readability.
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-1 sm:gap-6 sm:px-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold sm:text-2xl">Proxy Pools</h1>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:flex sm:items-center">
          <div className="relative" ref={relayMenuRef}>
            <Button
              size="sm"
              variant="secondary"
              icon="rocket_launch"
              aria-expanded={showRelayMenu}
              aria-haspopup="menu"
              aria-controls="relay-menu"
              onClick={() => setShowRelayMenu(!showRelayMenu)}
            >
              Deploy Relay
              <span className="material-symbols-outlined ml-1 text-[18px]">
                {showRelayMenu ? "expand_less" : "expand_more"}
              </span>
            </Button>

            {showRelayMenu && (
              <div id="relay-menu" role="menu" aria-label="Deploy relay" className="absolute left-0 top-full z-50 mt-1 w-48 rounded-[16px] lg-menu p-1.5 sm:left-auto sm:right-0">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    openCloudflareModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-orange-500">cloud</span>
                  Cloudflare Relay
                </button>
                <button
                  onClick={() => {
                    openVercelModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-blue-500">cloud_upload</span>
                  Vercel Relay
                </button>
                <button
                  onClick={() => {
                    openDenoModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-green-500">terminal</span>
                  Deno Relay
                </button>
                <button
                  onClick={() => {
                    openNetlifyModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-teal-500">deployed_code</span>
                  Netlify Relay
                </button>
              </div>
            )}
          </div>

          <Button size="sm" variant="secondary" icon="upload" onClick={openBatchImportModal}>
            Batch Import
          </Button>
          <Button size="sm" icon="add" onClick={openCreateModal}>Add Proxy Pool</Button>
        </div>
      </div>

      <Card>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Input
            placeholder="Cari nama pool…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="min-w-[12rem] flex-1 sm:flex-none sm:w-64"
          />
          <SegmentedControl
            options={[
              { value: "all", label: "All" },
              { value: "active", label: "Active" },
              { value: "inactive", label: "Inactive" },
              { value: "failed", label: "Failed" },
            ]}
            value={statusFilter}
            onChange={(v) => { setStatusFilter(v); setPage(1); }}
            size="sm"
          />
          {total > 0 && (
            <label className="flex items-center gap-1.5 text-xs text-text-muted cursor-pointer">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleSelectAll}
                disabled={bulkBusy || healthChecking}
                className="size-4 rounded border-black/20 dark:border-white/20"
              />
              {allSelected ? "Unselect visible" : "Select all visible"}
            </label>
          )}
          <Badge variant="default">Total: {total}</Badge>
          <Badge variant="success">Active: {activeCount}</Badge>
          {failedCount > 0 && <Badge variant="error">Failed: {failedCount}</Badge>}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              icon={healthChecking ? "progress_activity" : "health_and_safety"}
              onClick={handleHealthCheck}
              disabled={healthChecking || bulkBusy || total === 0}
            >
              {healthChecking
                ? `Checking ${healthProgress.current}/${healthProgress.total}`
                : selectedIds.length > 0
                  ? `Health Check (${selectedIds.length})`
                  : "Health Check (all)"}
            </Button>
            {failedCount > 0 && (
              <Button size="sm" variant="danger" icon="delete" onClick={handleDeleteFailed} disabled={bulkBusy || healthChecking}>
                Delete failed ({failedCount})
              </Button>
            )}
            <Button size="sm" variant="danger" icon="delete_forever" onClick={handleDeleteAll} disabled={bulkBusy || healthChecking || total === 0}>
              Delete all
            </Button>
          </div>
        </div>

        {healthChecking && healthProgress.total > 0 && (
          <div className="mb-4" role="progressbar" aria-valuemin={0} aria-valuemax={healthProgress.total} aria-valuenow={healthProgress.current} aria-label="Health check progress">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-500"
                style={{ width: `${Math.min(100, Math.round((healthProgress.current / healthProgress.total) * 100))}%` }}
              />
            </div>
            <p className="mt-1 text-[11px] text-text-muted">
              Checking {healthProgress.current}/{healthProgress.total} proxies…
            </p>
          </div>
        )}

        {(selectedIds.length > 0 || healthChecking) && (
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-brand-500/30 bg-brand-500/5 px-3 py-2">
            <span className="material-symbols-outlined text-[18px] text-primary">checklist</span>
            <span className="text-xs font-medium text-primary">
              {selectedIds.length > 0 ? `${selectedIds.length} selected` : "Visible pools"}
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {selectedIds.length > 0 && (
                <>
                  <Button size="sm" variant="secondary" icon="toggle_on" onClick={() => bulkSetActive(true)} disabled={bulkBusy || healthChecking}>
                    Activate
                  </Button>
                  <Button size="sm" variant="secondary" icon="toggle_off" onClick={() => bulkSetActive(false)} disabled={bulkBusy || healthChecking}>
                    Deactivate
                  </Button>
                  <Button size="sm" variant="secondary" icon="delete" onClick={bulkDelete} disabled={bulkBusy || healthChecking}>
                    Delete
                  </Button>
                  <Button size="sm" variant="ghost" onClick={clearSelection} disabled={bulkBusy || healthChecking}>
                    Clear
                  </Button>
                </>
              )}
            </div>
          </div>
        )}

        {proxyPools.length === 0 ? (
          <div className="text-center py-10">
            <p className="text-text-main font-medium mb-1">{appliedSearch ? `No pools match "${appliedSearch}"` : statusFilter !== "all" ? `No ${statusFilter} pools` : "No proxy pool entries yet"}</p>
            <p className="text-sm text-text-muted mb-4">
              {appliedSearch ? "Try a different search." : "Create a proxy pool entry, then assign it to connections."}
            </p>
            <Button icon="add" onClick={openCreateModal}>Add Proxy Pool</Button>
          </div>
        ) : visiblePools.length === 0 ? (
          <p className="py-10 text-center text-sm text-text-muted">No proxy pools match this status.</p>
        ) : (
          <div className="flex flex-col divide-y divide-black/[0.04] dark:divide-white/[0.05]">
            {visiblePools.map((pool) => (
              <div key={pool.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <input
                    type="checkbox"
                    aria-label={`Select ${pool.name}`}
                    checked={selectedIds.includes(pool.id)}
                    onChange={(event) => toggleSelect(pool.id, event.target.checked, event.nativeEvent.shiftKey === true)}
                    disabled={bulkBusy || healthChecking}
                    className="mt-1 size-4 shrink-0 rounded border-black/20 dark:border-white/20"
                  />
                  <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="min-w-0 max-w-full truncate text-sm font-medium sm:max-w-[18rem]">{pool.name}</p>
                    <Badge variant={getStatusVariant(pool.testStatus)} size="sm" dot>
                      {pool.testStatus || "unknown"}
                    </Badge>
                    <Badge variant={pool.isActive ? "success" : "default"} size="sm">
                      {pool.isActive ? "active" : "inactive"}
                    </Badge>
                    {pool.type && pool.type !== "http" && (
                      <Badge variant="default" size="sm">{pool.type} relay</Badge>
                    )}
                    {pool.strictProxy && (
                      <Badge variant="warning" size="sm">strict</Badge>
                    )}
                    <Badge variant="default" size="sm">
                      {pool.boundConnectionCount || 0} bound
                    </Badge>
                  </div>
                  <p className="text-xs text-text-muted truncate mt-1">{pool.proxyUrl}</p>
                  {pool.noProxy ? (
                    <p className="text-xs text-text-muted truncate">No proxy: {pool.noProxy}</p>
                  ) : null}
                  <p className="text-[11px] text-text-muted mt-1 break-words">
                    Last tested: {formatDateTime(pool.lastTestedAt)}
                    {pool.lastError ? ` · ${pool.lastError}` : ""}
                  </p>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-1">
                  <Toggle
                    size="sm"
                    checked={pool.isActive === true}
                    onChange={() => handleToggleActive(pool)}
                    title={pool.isActive ? "Disable" : "Enable"}
                  />
                  <button
                    onClick={() => handleTest(pool.id)}
                    className="p-2 rounded hover:bg-black/5 dark:hover:bg-white/5 text-text-muted hover:text-primary"
                    title="Test proxy"
                    aria-label="Test proxy"
                    disabled={testingId === pool.id}
                  >
                    <span
                      className="material-symbols-outlined text-[18px]"
                      style={testingId === pool.id ? { animation: "spin 1s linear infinite" } : undefined}
                    >
                      {testingId === pool.id ? "progress_activity" : "science"}
                    </span>
                  </button>
                  <button
                    onClick={() => openEditModal(pool)}
                    className="p-2 rounded hover:bg-black/5 dark:hover:bg-white/5 text-text-muted hover:text-primary"
                    title="Edit"
                    aria-label="Edit"
                  >
                    <span className="material-symbols-outlined text-[18px]">edit</span>
                  </button>
                  <button
                    onClick={() => handleDelete(pool)}
                    className="p-2 rounded hover:bg-red-500/10 text-red-500"
                    title="Delete"
                    aria-label="Delete"
                  >
                    <span className="material-symbols-outlined text-[18px]">delete</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {total > 0 && (
          <Pagination
            currentPage={page}
            pageSize={pageSize}
            totalItems={total}
            onPageChange={(p) => setPage(p)}
            onPageSizeChange={(s) => { setPageSize(s); setPage(1); }}
          />
        )}
      </Card>

      <Modal
        isOpen={showBatchImportModal}
        title="Batch Import Proxies"
        onClose={closeBatchImportModal}
      >
        <div className="flex flex-col gap-4">
          <div>
            <label className="text-sm font-medium text-text-main mb-1 block">Paste Proxy List (One per line)</label>
            <div className="flex gap-2 mb-2">
              <input
                ref={batchFileInputRef}
                type="file"
                accept=".txt,text/plain"
                multiple
                className="hidden"
                onChange={handleBatchFileInputChange}
              />
              <Button size="sm" variant="secondary" icon="upload_file" onClick={() => batchFileInputRef.current?.click()} disabled={importing}>
                Upload .txt File
              </Button>
            </div>
            <div
              className="relative"
              onDragOver={handleBatchDragOver}
              onDragLeave={handleBatchDragLeave}
              onDrop={handleBatchDrop}
            >
              <textarea
                value={batchImportText}
                onChange={(e) => { setBatchImportText(e.target.value); setBatchFileInfo(null); }}
                placeholder={"http://user:pass@127.0.0.1:7897\n127.0.0.1:7897:user:pass"}
                className={`w-full min-h-[180px] py-2 px-3 text-sm text-text-main focus:ring-1 focus:ring-primary/30 focus:border-primary/50 focus:outline-none transition-all ${isBatchDragging ? "ring-2 ring-primary" : ""}`}
              />
              {isBatchDragging && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/90 dark:bg-black/80 rounded-md pointer-events-none">
                  <span className="material-symbols-outlined text-3xl text-primary mb-1">upload_file</span>
                  <span className="text-sm font-medium text-primary">Drop .txt files here</span>
                </div>
              )}
            </div>
            {batchFileInfo && (
              <div className="flex items-center gap-1.5 text-xs text-green-600 dark:text-green-400 font-medium bg-green-500/10 border border-green-500/20 px-2.5 py-1.5 rounded mt-2">
                <span className="material-symbols-outlined text-sm">check_circle</span>
                <span>
                  Loaded {batchFileInfo.linesCount} line(s) from {batchFileInfo.filesCount} file(s)
                </span>
              </div>
            )}
            {batchFileError && (
              <p className="text-xs text-red-500 break-words mt-1">{batchFileError}</p>
            )}
            <p className="text-xs text-text-muted mt-1">
              Supported formats: protocol://user:pass@host:port, host:port:user:pass
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button fullWidth onClick={handleBatchImport} disabled={!batchImportText.trim() || importing}>
              {importing ? "Importing..." : "Import"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeBatchImportModal} disabled={importing}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showVercelModal}
        title="Deploy Vercel Relay"
        onClose={closeVercelModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-blue-500/5 border border-blue-500/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Vercel Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys an edge relay function to Vercel. All AI provider requests will be forwarded through Vercel&apos;s edge network, masking your real IP from providers.
            </p>
            <ul className="text-xs text-text-muted list-disc pl-4 space-y-0.5">
              <li>Your IP is replaced by Vercel&apos;s dynamic edge IPs (hundreds of IPs across 20+ global regions)</li>
              <li>Vercel serves millions of apps — providers can&apos;t block Vercel IPs without affecting legitimate traffic</li>
              <li>Free tier: 100GB bandwidth/month, 500K edge invocations</li>
              <li>Deploy multiple relays on different accounts for more IP diversity</li>
            </ul>
          </div>
          <Input
            label="Vercel API Token"
            value={vercelForm.vercelToken}
            onChange={(e) => setVercelForm((prev) => ({ ...prev, vercelToken: e.target.value }))}
            placeholder="your-vercel-api-token"
            hint={<>Token is used once for deployment and not stored. <a href="https://vercel.com/account/tokens" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Get token →</a></>}
            type="password"
          />
          <Input
            label="Project Name"
            value={vercelForm.projectName}
            onChange={(e) => setVercelForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="my-relay"
            hint="Unique name for your Vercel project. Leave empty for auto-generated name."
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleVercelDeploy}
              disabled={!vercelForm.vercelToken.trim() || deploying}
            >
              {deploying ? "Deploying... (may take ~1 min)" : "Deploy"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeVercelModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showCloudflareModal}
        title="Deploy Cloudflare Relay"
        onClose={closeCloudflareModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-orange-500/5 border border-orange-500/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Cloudflare Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys a Cloudflare Worker as a proxy relay. All AI provider requests will be forwarded through Cloudflare&apos;s global edge network.
            </p>
            <ul className="text-xs text-text-muted list-disc pl-4 space-y-0.5">
              <li>High performance global routing and IP masking via Cloudflare Workers</li>
              <li>Free tier: 100,000 requests per day</li>
              <li>Requires Cloudflare Account ID and a Workers API Token (Edit Workers permission)</li>
            </ul>
            <div className="mt-2 pt-2 border-t border-orange-500/10 text-xs text-text-muted">
              <p className="font-medium text-text-main mb-1">How to generate your API Token:</p>
              <ol className="list-decimal pl-4 space-y-0.5">
                <li>Go to <b>My Profile</b> → <b>API Tokens</b> → <b>Create Token</b></li>
                <li>Scroll down to <b>Custom Token</b> and click <b>Get started</b></li>
                <li>Under <b>Permissions</b>: Account | Workers Scripts | Edit</li>
                <li>Under <b>Account Resources</b>: Include | Account | <i>Your Account Name</i></li>
                <li>Click <b>Continue to summary</b> → <b>Create Token</b></li>
              </ol>
            </div>
          </div>
          <Input
            label="Account ID"
            value={cloudflareForm.accountId}
            onChange={(e) => setCloudflareForm((prev) => ({ ...prev, accountId: e.target.value }))}
            placeholder="your-cloudflare-account-id"
            hint={<>Found on the right side of the Cloudflare dashboard overview page.</>}
          />
          <Input
            label="API Token"
            value={cloudflareForm.apiToken}
            onChange={(e) => setCloudflareForm((prev) => ({ ...prev, apiToken: e.target.value }))}
            placeholder="your-cloudflare-api-token"
            hint={<>Requires "Workers Scripts: Edit" permission. <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Get token →</a></>}
            type="password"
          />
          <Input
            label="Worker Name"
            value={cloudflareForm.projectName}
            onChange={(e) => setCloudflareForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="my-relay"
            hint="Unique name for your Cloudflare Worker. Leave empty for auto-generated name."
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleCloudflareDeploy}
              disabled={!cloudflareForm.accountId.trim() || !cloudflareForm.apiToken.trim() || deploying}
            >
              {deploying ? "Deploying..." : "Deploy Worker"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeCloudflareModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showDenoModal}
        title="Deploy Deno Relay"
        onClose={closeDenoModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-surface p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Deno Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys a relay worker to Deno Deploy&apos;s global edge network. All AI provider requests are forwarded through Deno&apos;s edge, masking your real IP.
            </p>
            <ul className="text-xs text-text-muted list-disc pl-4 space-y-0.5">
              <li>Deno Deploy v2 runs on a high-performance global edge network</li>
              <li>Free tier: 1M requests & 100GiB outbound traffic per month</li>
              <li>No per-request CPU time limits (unlike Vercel/Cloudflare)</li>
              <li>Support up to 20 active apps & 50 custom domains</li>
              <li>Deploy multiple relays for maximum IP diversity</li>
            </ul>
            <div className="mt-2 pt-2 border-t border-black/10 dark:border-white/10 text-xs text-text-muted">
              <p className="font-medium text-text-main mb-1">How to generate API token:</p>
              <ol className="list-decimal pl-4 space-y-0.5">
                <li>Go to <b>console.deno.com</b></li>
                <li>Select your <b>Organization</b> → <b>Settings</b> → <b>Organization Tokens</b></li>
                <li>Create a <b>Organization Token</b> (prefix <b>ddo_</b>)</li>
              </ol>
            </div>
          </div>
          <Input
            label="Deno Deploy API Token"
            value={denoForm.denoToken}
            onChange={(e) => setDenoForm((prev) => ({ ...prev, denoToken: e.target.value }))}
            placeholder="ddo_xxxxxxxxxxxxxxxx"
            hint={<>Token is used once for deployment, not stored. Found in Organization Settings.</>}
            type="password"
          />
          <Input
            label="Organization Domain"
            value={denoForm.orgDomain}
            onChange={(e) => setDenoForm((prev) => ({ ...prev, orgDomain: e.target.value }))}
            placeholder="your-org.deno.net"
            hint="Organization's default domain. Your relay URL will be in the format: https://my-relay.your-org.deno.net"
          />
          <Input
            label="App Name"
            value={denoForm.projectName}
            onChange={(e) => setDenoForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="deno-relay"
            hint="Unique app name. Leave empty for auto-generated name."
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleDenoDeploy}
              disabled={!denoForm.denoToken.trim() || !denoForm.orgDomain.trim() || deploying}
            >
              {deploying ? "Deploying..." : "Deploy Relay"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeDenoModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showNetlifyModal}
        title="Deploy Netlify Relay"
        onClose={closeNetlifyModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-teal-500/5 border border-teal-500/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Netlify Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys a serverless relay function to Netlify&apos;s global edge network. All AI provider requests are forwarded through Netlify&apos;s edge, masking your real IP.
            </p>
            <ul className="text-xs text-text-muted list-disc pl-4 space-y-0.5">
              <li>Runs on Netlify Functions with a 60-second execution limit and streaming support</li>
              <li>Free tier: 125,000 function invocations and 100GB bandwidth per month</li>
              <li>Relay URL format: https://your-site.netlify.app/.netlify/functions/relay</li>
              <li>Deploy multiple relays on different accounts for more IP diversity</li>
            </ul>
            <div className="mt-2 pt-2 border-t border-teal-500/10 text-xs text-text-muted">
              <p className="font-medium text-text-main mb-1">How to generate API token:</p>
              <ol className="list-decimal pl-4 space-y-0.5">
                <li>Go to <b>User Settings</b> → <b>Applications</b> → <b>Personal access tokens</b></li>
                <li>Select <b>New access token</b> and generate a token</li>
                <li>Copy the token — you won&apos;t see it again after leaving the page</li>
              </ol>
            </div>
          </div>
          <Input
            label="Netlify API Token"
            value={netlifyForm.netlifyToken}
            onChange={(e) => setNetlifyForm((prev) => ({ ...prev, netlifyToken: e.target.value }))}
            placeholder="nfp_xxxxxxxxxxxxxxxx"
            hint={<>Token is used once for deployment and not stored. <a href="https://app.netlify.com/user/applications#personal-access-tokens" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Get token →</a></>}
            type="password"
          />
          <Input
            label="Site Name"
            value={netlifyForm.projectName}
            onChange={(e) => setNetlifyForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="netlify-relay"
            hint="Unique site name (lowercase letters, numbers, hyphens). Your relay URL will be https://site-name.netlify.app/.netlify/functions/relay"
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleNetlifyDeploy}
              disabled={!netlifyForm.netlifyToken.trim() || deploying}
            >
              {deploying ? "Deploying... (may take ~1 min)" : "Deploy"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeNetlifyModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showFormModal}
        title={editingProxyPool ? "Edit Proxy Pool" : "Add Proxy Pool"}
        onClose={closeFormModal}
      >
        <div className="flex flex-col gap-4">
          <Input
            label="Name"
            value={formData.name}
            onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="Office Proxy"
          />
          <Input
            label="Proxy URL"
            value={formData.proxyUrl}
            onChange={(e) => setFormData((prev) => ({ ...prev, proxyUrl: e.target.value }))}
            placeholder="http://127.0.0.1:7897"
            hint={editingProxyPool && formData.proxyUrl.includes(":***@")
              ? "Password is hidden. Leave the URL unchanged to keep it, or paste the full URL to replace it."
              : undefined}
          />
          <Input
            label="No Proxy"
            value={formData.noProxy}
            onChange={(e) => setFormData((prev) => ({ ...prev, noProxy: e.target.value }))}
            placeholder="localhost,127.0.0.1,.internal"
            hint="Comma-separated hosts/domains to bypass proxy"
          />

          <div className="flex flex-col gap-3 rounded-lg border border-border/50 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-sm">Active</p>
              <p className="text-xs text-text-muted">Inactive pools are ignored by runtime resolution.</p>
            </div>
            <Toggle
              checked={formData.isActive === true}
              onChange={() => setFormData((prev) => ({ ...prev, isActive: !prev.isActive }))}
              disabled={saving}
            />
          </div>

          <div className="flex flex-col gap-3 rounded-lg border border-border/50 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-sm">Strict Proxy</p>
              <p className="text-xs text-text-muted">Fail request if proxy is unreachable instead of falling back to direct.</p>
            </div>
            <Toggle
              checked={formData.strictProxy === true}
              onChange={() => setFormData((prev) => ({ ...prev, strictProxy: !prev.strictProxy }))}
              disabled={saving}
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleSave}
              disabled={!formData.name.trim() || !formData.proxyUrl.trim() || saving}
            >
              {saving ? "Saving..." : "Save"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeFormModal} disabled={saving}>
              Cancel
            </Button>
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
        confirmText={confirmState?.confirmText || "Confirm"}
        variant="danger"
      />
    </div>
  );
}
