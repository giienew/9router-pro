"use client";

import { useState, useEffect } from "react";
import { usePathname } from "next/navigation";
import { useNotificationStore } from "@/store/notificationStore";
import Sidebar from "../Sidebar";
import Header from "../Header";
import WelcomeModal, { WELCOME_STORAGE_KEY } from "../WelcomeModal";

function getToastStyle(type) {
  if (type === "success") {
    return {
      wrapper: "border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400",
      icon: "check_circle",
    };
  }
  if (type === "error") {
    return {
      wrapper: "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
      icon: "error",
    };
  }
  if (type === "warning") {
    return {
      wrapper: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
      icon: "warning",
    };
  }
  return {
    wrapper: "border-blue-500/30 bg-blue-500/10 text-blue-600 dark:text-blue-400",
    icon: "info",
  };
}

export default function DashboardLayout({ children }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const pathname = usePathname();
  // Prompt Injection renders its sections as direct children of the page
  // scroll container (no max-w-7xl wrapper) so the Templates section can
  // be a scroll-snap area: the page snaps to it instead of resting with
  // the first template row half-cut under the floating header pill.
  const isPromptInjection = pathname === "/dashboard/prompt-injection";
  // Route change (incl. browser back) closes the mobile drawer; Escape too.
  useEffect(() => { setSidebarOpen(false); }, [pathname]);
  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setSidebarOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sidebarOpen]);
  const notifications = useNotificationStore((state) => state.notifications);
  const removeNotification = useNotificationStore((state) => state.removeNotification);

  // Welcome popup — shown once on first dashboard open. The seen flag is
  // versioned (WELCOME_STORAGE_KEY) so a future release can re-show it
  // by bumping the version.
  useEffect(() => {
    try {
      if (typeof window !== "undefined" && !window.localStorage.getItem(WELCOME_STORAGE_KEY)) {
        setWelcomeOpen(true);
      }
    } catch {
      // Storage unavailable (private mode, blocked cookies) — still show it.
      setWelcomeOpen(true);
    }
  }, []);

  const closeWelcome = () => {
    try {
      window.localStorage.setItem(WELCOME_STORAGE_KEY, "1");
    } catch {
      // Ignore storage failures — the modal still closes.
    }
    setWelcomeOpen(false);
  };

  // Preload heavy usage charts in background when browser is idle
  useEffect(() => {
    if (!sidebarOpen) return;
    document.documentElement.classList.add("lg-sidebar-open");
    const handleEscape = (event) => {
      if (event.key === "Escape") setSidebarOpen(false);
    };
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.documentElement.classList.remove("lg-sidebar-open");
      document.removeEventListener("keydown", handleEscape);
    };
  }, [sidebarOpen]);

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-bg">
      <div className="fixed top-4 right-4 z-[80] flex w-[min(92vw,380px)] flex-col gap-2">
        {notifications.map((n) => {
          const style = getToastStyle(n.type);
          return (
            <div
              key={n.id}
              className={`lg-toast lg-materialize rounded-[18px] border px-3.5 py-2.5 ${style.wrapper}`}
            >
              <div className="flex items-start gap-2">
                <span className="material-symbols-outlined text-[18px] leading-5">{style.icon}</span>
                <div className="min-w-0 flex-1">
                  {n.title ? <p className="text-xs font-semibold mb-0.5">{n.title}</p> : null}
                  <p className="text-xs whitespace-pre-wrap break-words">{n.message}</p>
                </div>
                {n.dismissible ? (
                  <button
                    type="button"
                    onClick={() => removeNotification(n.id)}
                    className="flex size-8 shrink-0 items-center justify-center rounded text-current/70 hover:text-current"
                    aria-label="Dismiss notification"
                  >
                    <span className="material-symbols-outlined text-[16px]">close</span>
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-40 lg-scrim lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar - Desktop */}
      <div className="hidden lg:flex p-3 pr-0">
        <Sidebar />
      </div>

      {/* Sidebar - Mobile */}
      <div
        className={`fixed inset-y-0 left-0 z-50 h-dvh transform lg:hidden transition-transform duration-300 ease-in-out ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <Sidebar onClose={() => setSidebarOpen(false)} />
      </div>

      {/* Main content */}
      <main className="flex flex-col flex-1 h-full min-w-0 relative transition-colors duration-300 isolate">
        <Header key={pathname} onMenuClick={() => setSidebarOpen(true)} />
        <div
          className={`flex-1 overflow-y-auto custom-scrollbar ${pathname === "/dashboard/basic-chat" ? "" : "p-6 lg:p-10"} ${pathname === "/dashboard/basic-chat" ? "flex flex-col overflow-hidden" : ""} ${isPromptInjection ? "snap-y snap-proximity" : ""}`}
        >
          {pathname === "/dashboard/basic-chat" ? (
            <div className="flex-1 w-full h-full flex flex-col">{children}</div>
          ) : isPromptInjection ? (
            children
          ) : (
            <div className="max-w-7xl mx-auto">{children}</div>
          )}
        </div>
      </main>
      <WelcomeModal isOpen={welcomeOpen} onClose={closeWelcome} />
    </div>
  );
}
