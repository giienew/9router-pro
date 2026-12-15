"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/shared/utils/cn";
import Button from "./Button";

// Shared dialog behavior: Escape, focus trap/restore and scroll lock.
export function useDialogBehavior({ isOpen, onClose, panelRef }) {
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const panel = panelRef.current;
    const previouslyFocused = document.activeElement;
    const wasLocked = document.documentElement.classList.contains("lg-scroll-locked");
    const bodyOverflow = document.body.style.overflow;
    const scrollRegion = document.querySelector(".lg-scroll-region");
    const regionOverflow = scrollRegion?.style.overflow;

    document.body.style.overflow = "hidden";
    document.documentElement.classList.add("lg-scroll-locked");
    if (scrollRegion) scrollRegion.style.overflow = "hidden";

    const selector = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const getFocusable = () => Array.from(panel?.querySelectorAll(selector) || [])
      .filter((el) => el.getClientRects().length > 0);

    const focusFirst = () => {
      const first = getFocusable()[0];
      if (first) first.focus();
      else panel?.focus();
    };
    const timer = window.setTimeout(focusFirst, 0);

    const handleKeyDown = (event) => {
      // A nested picker/confirmation owns Escape and Tab until it closes.
      if (panel?.inert) return;
      // Only the topmost dialog (last in DOM order — portals append in open
      // order) handles Escape/Tab, so a picker over a form closes alone.
      if (panel) {
        const dialogs = document.querySelectorAll('[role="dialog"]');
        if (dialogs.length && dialogs[dialogs.length - 1] !== panel) return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;

      const items = getFocusable();
      if (!items.length) {
        event.preventDefault();
        panel?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (!panel?.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = bodyOverflow;
      if (!wasLocked) document.documentElement.classList.remove("lg-scroll-locked");
      if (scrollRegion) scrollRegion.style.overflow = regionOverflow || "";
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus();
    };
  }, [isOpen, panelRef]);
}

// Open modals, topmost last. Escape closes only the topmost one, so a picker
// opened over a form closes just the picker — not the form underneath it.
// Drawer registers here too, so a drawer under a modal does not steal Escape.
const openModals = [];

export function registerTopmostModal(entry) {
  openModals.push(entry);
  return () => {
    const i = openModals.indexOf(entry);
    if (i !== -1) openModals.splice(i, 1);
  };
}

export function isTopmostModal(entry) {
  return openModals[openModals.length - 1] === entry;
}

export default function Modal({
  isOpen,
  onClose,
  title,
  children,
  footer,
  size = "md",
  closeOnOverlay = true,
  showTrafficLights = true,
  inert = false,
  className,
  bodyClassName,
}) {
  const panelRef = useRef(null);
  const sizes = {
    xs: "max-w-[300px]",
    sm: "max-w-sm",
    md: "max-w-md",
    lg: "max-w-lg",
    xl: "max-w-xl",
    full: "max-w-4xl",
  };

  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  // Escape, focus trap/restore and scroll lock (topmost dialog only).
  useDialogBehavior({ isOpen, onClose, panelRef });

  // Register in the topmost stack so a Drawer under this modal does not
  // steal Escape (Drawer checks isTopmostModal before closing).
  useEffect(() => {
    if (!isOpen) return undefined;
    const entry = { close: () => onCloseRef.current?.() };
    return registerTopmostModal(entry);
  }, [isOpen]);

  if (!isOpen) return null;

  // Render at <body> level: several callers live inside the dashboard
  // header, whose backdrop-blur creates a containing block that traps
  // position:fixed — the dialog would anchor to the header box instead of
  // the viewport and clip off-screen. A portal escapes every ancestor.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Overlay */}
      <div
        className="absolute inset-0 lg-scrim fade-in"
        onClick={closeOnOverlay ? onClose : undefined}
      />

      {/* Modal content */}
      <div
        ref={panelRef}
        role="dialog"
        inert={inert}
        aria-modal="true"
        aria-label={title || "Dialog"}
        tabIndex={-1}
        className={cn(
          "relative flex max-h-[calc(100dvh-2rem)] w-full flex-col bg-surface",
          "border border-border-subtle",
          "rounded-[24px] shadow-[var(--shadow-elev)]",
          "fade-in",
          sizes[size],
          className
        )}
      >
        {/* Header */}
        {(title || showTrafficLights) && (
          <div className="flex min-h-12 items-center justify-between gap-3 border-b border-border p-2 pl-4">
            {title ? (
              <h2 className="min-w-0 truncate text-lg font-semibold text-text-main">{title}</h2>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex size-8 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-black/[0.04] hover:text-text-main dark:hover:bg-white/8"
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>
        )}

        {/* Body */}
        <div className={cn("min-h-0 overflow-y-auto p-6 custom-scrollbar", bodyClassName)}>{children}</div>

        {/* Footer */}
        {footer && (
          <div className="flex items-center justify-end gap-3 p-5 px-6 border-t border-border">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

export function ConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title = "Confirm",
  message,
  confirmText = "Confirm",
  cancelText = "Cancel",
  variant = "danger",
  loading = false,
}) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            {cancelText}
          </Button>
          <Button variant={variant} onClick={onConfirm} loading={loading}>
            {confirmText}
          </Button>
        </>
      }
    >
      <p className="text-text-muted">{message}</p>
    </Modal>
  );
}
