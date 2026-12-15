"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import PropTypes from "prop-types";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/shared/utils/cn";
import { APP_CONFIG, UPDATER_CONFIG } from "@/shared/constants/config";
import { MEDIA_PROVIDER_KINDS } from "@/shared/constants/providers";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import useSettingsStore from "@/store/settingsStore";
import Button from "./Button";
import ModderSocials from "./ModderSocials";
import { ConfirmModal } from "./Modal";

// const VISIBLE_MEDIA_KINDS = ["embedding", "image", "imageToText", "tts", "stt", "webSearch", "webFetch", "video", "music"];
const VISIBLE_MEDIA_KINDS = ["embedding", "image", "video", "tts", "stt", "systemone"];
// Combined entry: webSearch + webFetch share one page at /dashboard/media-providers/web
const COMBINED_WEB_ITEM = { id: "web", label: "Web Fetch & Search", icon: "travel_explore", href: "/dashboard/media-providers/web" };

const navItems = [
  { href: "/dashboard", label: "Dashboard", icon: "dashboard", color: "#E879F9" },
  { href: "/dashboard/endpoint", label: "Endpoint & Key", icon: "api", color: "#A78BFA" },
  { href: "/dashboard/providers", label: "Providers", icon: "dns", color: "#60A5FA" },
  { href: "/dashboard/combos", label: "Combos", icon: "layers", color: "#F472B6" },
  { href: "/dashboard/usage", label: "Usage", icon: "bar_chart", color: "#34D399" },
  { href: "/dashboard/admin", label: "Admin", icon: "admin_panel_settings", color: "#F87171" },
  { href: "/dashboard/quota", label: "Provider Quota", icon: "data_usage", color: "#2DD4BF" },
  { href: "/dashboard/token-saver", label: "Token Saver", icon: "savings", color: "#FBBF24" },
  { href: "/dashboard/prompt-injection", label: "Prompt Injection", icon: "skull", color: "#C084FC", badge: "PRO" },
  { href: "/dashboard/cli-tools", label: "CLI Tools", icon: "terminal", color: "#22D3EE" },
];

const debugItems = [
  { href: "/dashboard/console-log", label: "Console Log", icon: "monitor", color: "#FB923C" },
  { href: "/dashboard/translator", label: "Translator (debug)", icon: "translate", color: "#818CF8" },
];

const systemItems = [
  { href: "/dashboard/proxy-pools", label: "Proxy Pools", icon: "lan", color: "#38BDF8" },
  { href: "/dashboard/automation", label: "Automation", icon: "tune", color: "#FB923C" },
  { href: "/dashboard/skills", label: "Skills", icon: "extension", color: "#34D399" },
];

let versionPromise = null;
let versionCache = null;
function fetchVersionShared() {
  if (versionCache && Date.now() - versionCache.ts < 3600000) {
    return Promise.resolve(versionCache.data);
  }
  if (!versionPromise) {
    versionPromise = fetch("/api/version")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        versionCache = { ts: Date.now(), data };
        return data;
      })
      .finally(() => { versionPromise = null; });
  }
  return versionPromise;
}

export default function Sidebar({ onClose }) {
  const pathname = usePathname();
  // Media accordion opens by default (G13/G17): hidden kinds were
  // undiscoverable when closed with no hint of what sits inside.
  const [mediaOpen, setMediaOpen] = useState(true);
  const [isDisconnected, setIsDisconnected] = useState(false);
  const [updateInfo, setUpdateInfo] = useState(null);
  const [versionCheckFailed, setVersionCheckFailed] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [shutdownCountdown, setShutdownCountdown] = useState(0);
  const [enableTranslator, setEnableTranslator] = useState(false);
  const { copied, copy } = useCopyToClipboard(2000);
  const shutdownTimerRef = useRef(null);

  const mainNavItems = navItems;

  // Manual-update command: pin the exact version the panel title promises when the
  // version check already knows it; otherwise fall back to registry latest. Never a
  // GitHub install — master lags the release, so it would land users on the old version.
  const INSTALL_CMD = updateInfo?.latestVersion
    ? `npm i -g 9router-pro@${updateInfo.latestVersion} --prefer-online`
    : UPDATER_CONFIG.installCmdLatest;

  useEffect(() => {
    useSettingsStore.getState().fetchSettings().then((data) => {
      if (data?.enableTranslator) setEnableTranslator(true);
    });
  }, []);

  // Version check (G12): re-polls on the API's 1h cache interval instead
  // of running once, and surfaces a visible "check failed" state instead
  // of failing silently. Release-only rule unchanged: /api/version only
  // reports published GitHub releases, never bare pushes.
  const checkVersion = useCallback(async () => {
    // Desktop + mobile Sidebar both mount; share one in-flight request
    // and one hourly result instead of double-polling /api/version.
    try {
      const data = await fetchVersionShared();
      if (data.hasUpdate) setUpdateInfo(data);
      setVersionCheckFailed(false);
    } catch {
      setVersionCheckFailed(true);
    }
  }, []);

  // Lazy check for new npm version in background after initial render
  useEffect(() => {
    const timer = setTimeout(checkVersion, 2500);
    const interval = setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) checkVersion();
    }, 3600000);
    return () => { clearTimeout(timer); clearInterval(interval); };
  }, [checkVersion]);

  const isActive = (href) => {
    if (href === "/dashboard") {
      return pathname === "/dashboard";
    }
    if (href === "/dashboard/endpoint") {
      return pathname.startsWith("/dashboard/endpoint");
    }
    return pathname.startsWith(href);
  };

  // Open manual update panel (no countdown yet — user must click Copy to trigger shutdown)
  const handleUpdate = () => {
    setShowUpdateModal(false);
    setIsUpdating(true);
  };

  // Triggered by Copy button inside ManualUpdatePanel: copy + countdown + shutdown
  const handleCopyAndShutdown = async () => {
    try { await navigator.clipboard.writeText(INSTALL_CMD); } catch { /* clipboard blocked */ }
    copy(INSTALL_CMD);
    let remaining = UPDATER_CONFIG.shutdownCountdownSec;
    setShutdownCountdown(remaining);
    if (shutdownTimerRef.current) clearInterval(shutdownTimerRef.current);
    shutdownTimerRef.current = setInterval(() => {
      remaining -= 1;
      setShutdownCountdown(remaining);
      if (remaining <= 0) {
        clearInterval(shutdownTimerRef.current);
        shutdownTimerRef.current = null;
        fetch("/api/version/shutdown", { method: "POST" }).catch(() => {});
        setIsDisconnected(true);
      }
    }, 1000);
  };

  const handleCancelUpdate = () => {
    // Cancel must actually stop the shutdown — previously the interval
    // kept running and killed the server after the user cancelled.
    if (shutdownTimerRef.current) {
      clearInterval(shutdownTimerRef.current);
      shutdownTimerRef.current = null;
    }
    setIsUpdating(false);
    setShutdownCountdown(0);
  };

  useEffect(() => () => {
    if (shutdownTimerRef.current) clearInterval(shutdownTimerRef.current);
  }, []);

  // Note: legacy updater poll removed. New flow: copy install cmd + shutdown server,
  // user runs the command manually in another terminal.


  return (
    <>
      <aside className="flex w-72 flex-col border-r border-border-subtle transition-colors duration-300 h-full max-h-dvh overflow-hidden">
        {/* Traffic lights + modder credit, one aligned row */}
        <div className="flex items-center gap-2 px-4 sm:px-6 pt-5 pb-2">
          <div className="w-3 h-3 rounded-full bg-[#FF5F56]" />
          <div className="w-3 h-3 rounded-full bg-[#FFBD2E]" />
          <div className="w-3 h-3 rounded-full bg-[#27C93F]" />

          <span className="ml-auto flex items-center gap-2.5">
            <span className="text-[11px] leading-tight whitespace-nowrap text-text-subtle">
              Modder by <span className="font-semibold text-brand-500">Gienetic</span>
            </span>
            <ModderSocials />
          </span>
        </div>

        {/* Logo */}
        <div className="px-5 py-3 flex flex-col gap-2">
          <Link href="/dashboard" className="flex items-center gap-3">
            <img src="/logo-pro-v4.png" alt="9Router Pro" className="size-12 rounded-[12px]" />
            <div className="flex flex-col">
              <h1 className="text-lg font-semibold tracking-tight text-text-main">
                {APP_CONFIG.name}
              </h1>
              <span className="text-xs text-text-muted">v{APP_CONFIG.version}</span>
            </div>
          </Link>
          {updateInfo && (
            <div className="flex flex-col gap-1.5 rounded p-1 -m-1">
              <span className="text-xs font-semibold text-green-700 dark:text-amber-500">
                ↑ New version available: v{updateInfo.latestVersion}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowUpdateModal(true)}
                  className="min-h-9 px-3 py-1.5 rounded bg-green-600 hover:bg-green-700 dark:bg-amber-500 dark:hover:bg-amber-600 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  Update now
                </button>
                <button
                  onClick={() => copy(INSTALL_CMD)}
                  title="Copy install command"
                  className="flex-1 text-left hover:opacity-80 transition-opacity cursor-pointer min-w-0"
                >
                  <code className="block text-[10px] text-green-700/80 dark:text-amber-400/70 font-mono truncate">
                    {copied ? "✓ copied!" : INSTALL_CMD}
                  </code>
                </button>
              </div>
            </div>
          )}
          {versionCheckFailed && !updateInfo && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-text-muted">Version check failed — will retry hourly.</span>
              <button
                onClick={checkVersion}
                className="text-xs font-medium text-primary hover:underline cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}
        </div>

        {/* Navigation */}
        <nav className="flex-1 min-h-0 px-4 py-2 space-y-0.5 overflow-y-auto overscroll-contain custom-scrollbar">
          {mainNavItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}

              aria-current={isActive(item.href) ? "page" : undefined}
              onClick={onClose}
              className={cn(
                "flex min-h-11 items-center gap-3 px-3 py-2.5 rounded-lg transition-all group",
                isActive(item.href)
                  ? "lg-nav-active text-text-main"
                  : "text-text-muted hover:text-text-main"
              )}
            >
              <span
                className={cn(
                  "material-symbols-outlined text-[12px]",
                  isActive(item.href) ? "fill-1" : "group-hover:text-primary transition-colors"
                )}
                style={item.color ? { color: item.color } : undefined}
              >
                {item.icon}
              </span>
              <span className="text-[13px] font-medium">{item.label}</span>
              {item.badge && (
                <span className="ml-auto text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-blue-500/15 text-blue-400">
                  {item.badge}
                </span>
              )}
            </Link>
          ))}

          {/* System section */}
          <div className="pt-4 mt-2 space-y-0.5">
            <p className="px-3 text-[11px] font-semibold text-text-muted uppercase tracking-wider mb-1.5">
              System
            </p>

            {/* Media Providers accordion */}
            <button
              type="button"
              aria-expanded={mediaOpen}
              aria-controls="media-providers-subnav"
              onClick={() => setMediaOpen((v) => !v)}
              aria-expanded={mediaOpen}
              className={cn(
                "w-full flex min-h-11 items-center gap-3 px-3 py-2.5 rounded-lg transition-all group",
                pathname.startsWith("/dashboard/media-providers")
                  ? "lg-nav-active text-text-main"
                  : "text-text-muted hover:text-text-main"
              )}
            >
              <span className="material-symbols-outlined text-[12px]">perm_media</span>
              <span className="text-[13px] font-medium flex-1 text-left">Media Providers</span>
              <span className="material-symbols-outlined text-[10px] transition-transform" style={{ transform: mediaOpen ? "rotate(180deg)" : "rotate(0deg)" }}>
                expand_more
              </span>
            </button>
            {mediaOpen && (
              <div id="media-providers-subnav" className="pl-3">
                {MEDIA_PROVIDER_KINDS.filter((k) => VISIBLE_MEDIA_KINDS.includes(k.id)).map((kind) => (
                  <Link
                    key={kind.id}
                    href={`/dashboard/media-providers/${kind.id}`}
                    onClick={onClose}
                    className={cn(
                      "flex min-h-11 items-center gap-3 px-4 py-2.5 rounded-lg transition-all group",
                      pathname.startsWith(`/dashboard/media-providers/${kind.id}`)
                        ? "lg-nav-active text-text-main"
                        : "text-text-muted hover:text-text-main"
                    )}
                  >
                    <span className="material-symbols-outlined text-[11px]">{kind.icon}</span>
                    <span className="text-[13px]">{kind.label}</span>
                  </Link>
                ))}
                <Link
                  key={COMBINED_WEB_ITEM.id}
                  href={COMBINED_WEB_ITEM.href}
                  onClick={onClose}
                  className={cn(
                    "flex min-h-11 items-center gap-3 px-4 py-2.5 rounded-lg transition-all group",
                    pathname.startsWith(COMBINED_WEB_ITEM.href)
                      ? "lg-nav-active text-text-main"
                      : "text-text-muted hover:text-text-main"
                  )}
                >
                  <span className="material-symbols-outlined text-[11px]">{COMBINED_WEB_ITEM.icon}</span>
                  <span className="text-[13px]">{COMBINED_WEB_ITEM.label}</span>
                </Link>
              </div>
            )}

            {systemItems.map((item) => (
              <Link
                key={item.href}
                href={item.href}

                aria-current={isActive(item.href) ? "page" : undefined}
                onClick={onClose}
                className={cn(
                  "flex min-h-11 items-center gap-3 px-3 py-2.5 rounded-lg transition-all group",
                  isActive(item.href)
                    ? "lg-nav-active text-text-main"
                    : "text-text-muted hover:text-text-main"
                )}
              >
                <span
                  className={cn(
                    "material-symbols-outlined text-[12px]",
                    isActive(item.href) ? "fill-1" : "group-hover:text-primary transition-colors"
                  )}
                style={item.color ? { color: item.color } : undefined}
                >
                  {item.icon}
                </span>
                <span className="text-[13px] font-medium">{item.label}</span>
              </Link>
            ))}

            {/* Debug items (inside System section, before Settings) */}
            {debugItems.map((item) => {
              const show = item.href !== "/dashboard/translator" || enableTranslator;
              return show ? (
                <Link
                  key={item.href}
                  href={item.href}

                  aria-current={isActive(item.href) ? "page" : undefined}
                  onClick={onClose}
                  className={cn(
                    "flex min-h-11 items-center gap-3 px-3 py-2.5 rounded-lg transition-all group",
                    isActive(item.href)
                      ? "lg-nav-active text-text-main"
                      : "text-text-muted hover:text-text-main"
                  )}
                >
                  <span
                    className={cn(
                      "material-symbols-outlined text-[12px]",
                      isActive(item.href) ? "fill-1" : "group-hover:text-primary transition-colors"
                    )}
                  style={item.color ? { color: item.color } : undefined}
                  >
                    {item.icon}
                  </span>
                  <span className="text-[13px] font-medium">{item.label}</span>
                </Link>
              ) : null;
            })}

            {/* Settings */}
            <Link
              href="/dashboard/profile"
              onClick={onClose}
              className={cn(
                "flex min-h-11 items-center gap-3 px-3 py-2.5 rounded-lg transition-all group",
                isActive("/dashboard/profile")
                  ? "bg-primary/10 text-primary"
                  : "text-text-muted hover:bg-surface-2 hover:text-text-main"
              )}
            >
              <span
                className={cn(
                  "material-symbols-outlined text-[18px]",
                  isActive("/dashboard/profile") ? "fill-1" : "group-hover:text-primary transition-colors"
                )}
                style={{ color: "#60A5FA" }}
              >
                settings
              </span>
              <span className="text-[13px] font-medium">Profile & Settings</span>
            </Link>

            {/* Remote */}
            <a
              href="https://9remote.cc"
              target="_blank"
              rel="noreferrer"
              onClick={onClose}
              className={cn(
                "flex min-h-11 items-center gap-3 px-3 py-2.5 rounded-lg transition-all group w-full",
                "text-text-muted hover:bg-surface-2 hover:text-text-main"
              )}
            >
              <span className="material-symbols-outlined text-[12px] group-hover:text-primary transition-colors">
                computer
              </span>
              <span className="text-[13px] font-medium">9Remote</span>
              <span className="ml-auto text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-orange-500/15 text-orange-400">
                HOT
              </span>
            </a>

            {/* 9English */}
            <a
              href="https://9english.net/"
              target="_blank"
              rel="noreferrer"
              onClick={onClose}
              className={cn(
                "flex min-h-11 items-center gap-3 px-3 py-2.5 rounded-lg transition-all group w-full",
                "text-text-muted hover:bg-surface-2 hover:text-text-main"
              )}
            >
              <span className="material-symbols-outlined text-[12px] group-hover:text-primary transition-colors">
                translate
              </span>
              <span className="text-[13px] font-medium">9English</span>
            </a>

            {/* About */}
            <Link
              href="/dashboard/about"
              onClick={onClose}
              className={cn(
                "flex min-h-11 items-center gap-3 px-3 py-2.5 rounded-lg transition-all group",
                isActive("/dashboard/about")
                  ? "bg-primary/10 text-primary"
                  : "text-text-muted hover:bg-surface-2 hover:text-text-main"
              )}
            >
              <span
                className={cn(
                  "material-symbols-outlined text-[18px]",
                  isActive("/dashboard/about") ? "fill-1" : "group-hover:text-primary transition-colors"
                )}
                style={{ color: "#FB7185" }}
              >
                favorite
              </span>
              <span className="text-[13px] font-medium">About</span>
            </Link>

          </div>
        </nav>

      </aside>


      {/* Update Confirmation Modal */}
      <ConfirmModal
        isOpen={showUpdateModal}
        onClose={() => setShowUpdateModal(false)}
        onConfirm={handleUpdate}
        title="Update 9Router Pro"
        message={`Show install command for v${updateInfo?.latestVersion || ""}? You can copy it and shutdown to install manually.`}
        confirmText="Show Command"
        cancelText="Cancel"
        variant="primary"
      />

      {/* Disconnected / Updating Overlay — portaled: the mobile Sidebar
          instance renders inside a transformed slide-over, which traps
          position:fixed (see Modal.js). */}
      {(isDisconnected || isUpdating) && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-6">
          {isUpdating ? (
            <ManualUpdatePanel
              latestVersion={updateInfo?.latestVersion}
              installCmd={INSTALL_CMD}
              copied={copied}
              onCopyAndShutdown={handleCopyAndShutdown}
              onCancel={handleCancelUpdate}
              countdown={shutdownCountdown}
              isDisconnected={isDisconnected}
            />
          ) : (
            <div className="text-center p-8">
              <div className="flex items-center justify-center size-16 rounded-full bg-red-500/20 text-red-500 mx-auto mb-4">
                <span aria-hidden="true" className="material-symbols-outlined text-[32px]">power_off</span>
              </div>
              <h2 className="text-xl font-semibold text-text-main mb-2">Server Disconnected</h2>
              <p className="text-text-muted mb-6">The proxy server has been stopped.</p>
              <Button variant="secondary" onClick={() => globalThis.location.reload()}>
                Reload Page
              </Button>
            </div>
          )}
        </div>,
        document.body
      )}
    </>
  );
}

Sidebar.propTypes = {
  onClose: PropTypes.func,
};

function ManualUpdatePanel({ latestVersion, installCmd, copied, onCopyAndShutdown, onCancel, countdown, isDisconnected }) {
  const isCountingDown = countdown > 0;
  return (
    <div className="w-full max-w-lg rounded-[28px] lg-glass-strong border border-border p-6 text-text-main">
      <div className="flex items-center gap-3 mb-4">
        <div className="flex items-center justify-center size-11 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-400">
          <span aria-hidden="true" className="material-symbols-outlined text-[24px]">content_copy</span>
        </div>
        <div>
          <h2 className="text-lg font-semibold">Update 9Router Pro{latestVersion ? ` to v${latestVersion}` : ""}</h2>
          <p className="text-xs text-white/60">
            {isDisconnected
              ? "Server stopped. Paste the command into a terminal to install."
              : isCountingDown
                ? `Command copied. Server will stop in ${countdown}s...`
                : "Click the button below to copy the install command and shutdown."}
          </p>
        </div>
      </div>

      <p className="text-sm text-text-main mb-2">Install command:</p>
      <div className="w-full px-3 py-2 rounded-[12px] lg-inset mb-4">
        <code className="text-xs font-mono text-amber-700 dark:text-amber-400 break-all">{installCmd}</code>
      </div>

      <ol className="text-xs text-text-muted space-y-1 list-decimal list-inside mb-4">
        <li>Click <strong>Copy & Shutdown</strong> below.</li>
        <li>Paste the command into your terminal and press Enter.</li>
        <li>Run <code className="px-1 rounded bg-surface-2 text-green-700 dark:text-green-400">9router</code> again after install.</li>
      </ol>

      {isDisconnected ? (
        <Button variant="secondary" fullWidth onClick={() => globalThis.location.reload()}>
          Reload Page
        </Button>
      ) : (
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={isCountingDown}>
            Cancel
          </Button>
          <Button variant="primary" fullWidth onClick={onCopyAndShutdown} disabled={isCountingDown}>
            {copied ? "✓ Copied — shutting down..." : isCountingDown ? `Shutting down in ${countdown}s` : "Copy & Shutdown"}
          </Button>
        </div>
      )}
    </div>
  );
}

ManualUpdatePanel.propTypes = {
  latestVersion: PropTypes.string,
  installCmd: PropTypes.string.isRequired,
  copied: PropTypes.bool,
  onCopyAndShutdown: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  countdown: PropTypes.number,
  isDisconnected: PropTypes.bool,
};
