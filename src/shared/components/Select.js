"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/shared/utils/cn";

// Custom dropdown (9Router Pro): the native <select> popup renders in
// OS gray and ignores the dashboard theme/accent. This listbox uses the
// same surface/border/brand tokens as the rest of the dashboard in
// dark and light, portals to <body> so cards/modals never clip it, and
// keeps the old API: onChange receives { target: { value } }.
export default function Select({
  label,
  options = [],
  value,
  onChange,
  placeholder = "Select an option",
  error,
  hint,
  disabled = false,
  required = false,
  className,
  selectClassName,
  name,
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState(null);
  const [highlight, setHighlight] = useState(-1);
  const btnRef = useRef(null);
  const listRef = useRef(null);
  const listId = useId();
  const selected = options.find((o) => String(o.value) === String(value ?? ""));

  const place = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setRect(r);
  };

  const toggle = () => {
    if (disabled) return;
    if (!open) {
      place();
      setHighlight(Math.max(0, options.findIndex((o) => String(o.value) === String(value ?? ""))));
    }
    setOpen(!open);
  };

  const pick = (option) => {
    setOpen(false);
    btnRef.current?.focus();
    onChange?.({ target: { value: option.value, name } });
  };

  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => {
      if (!btnRef.current?.contains(e.target) && !listRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { setOpen(false); btnRef.current?.focus(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); setHighlight((h) => Math.min(options.length - 1, h + 1)); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((h) => Math.max(0, h - 1)); }
      else if (e.key === "Enter" && highlight >= 0 && options[highlight]) { e.preventDefault(); pick(options[highlight]); }
    };
    const onMove = () => place();
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, options, highlight]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${highlight}"]`)?.scrollIntoView({ block: "nearest" });
  }, [highlight, open]);

  const menuHeight = Math.min(options.length * 40 + 12, 320);
  const flipUp = rect && rect.bottom + menuHeight + 8 > window.innerHeight && rect.top > menuHeight;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {label && (
        <label className="text-sm font-medium text-text-main">
          {label}
          {required && <span className="text-red-500 ml-1">*</span>}
        </label>
      )}
      <div className="relative">
        <button
          ref={btnRef}
          type="button"
          name={name}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listId}
          data-select-trigger
          onClick={toggle}
          className={cn(
            "flex w-full items-center justify-between gap-2 py-2.5 px-3 text-left text-sm",
            "bg-surface-2 border border-transparent rounded-[10px]",
            "focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500/40",
            "transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed",
            selected ? "text-text-main" : "text-text-muted",
            error && "ring-1 ring-red-500 focus:ring-2 focus:ring-red-500/40 border-red-500/40",
            selectClassName
          )}
        >
          <span className="min-w-0 truncate">{selected ? selected.label : placeholder}</span>
          <span className={cn("material-symbols-outlined shrink-0 text-[20px] text-text-muted transition-transform duration-150", open && "rotate-180")}>
            expand_more
          </span>
        </button>
      </div>
      {open && rect && createPortal(
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          data-select-menu
          className="fixed z-[120] overflow-y-auto rounded-xl border border-border bg-surface p-1.5 shadow-[var(--shadow-elevated)]"
          style={{
            // Menu may grow past a narrow trigger so long option labels
            // (e.g. strategy names) stay readable instead of truncating.
            left: Math.max(8, Math.min(rect.left, window.innerWidth - Math.min(Math.max(rect.width, 340), window.innerWidth - 16) - 8)),
            width: Math.min(Math.max(rect.width, 340), window.innerWidth - 16),
            maxHeight: 320,
            ...(flipUp ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
          }}
        >
          {options.map((option, idx) => {
            const isSelected = String(option.value) === String(value ?? "");
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-idx={idx}
                onMouseEnter={() => setHighlight(idx)}
                onClick={() => pick(option)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors",
                  isSelected ? "bg-brand-500/15 font-medium text-brand-700 dark:text-brand-300" : "text-text-main",
                  idx === highlight && !isSelected && "bg-surface-3",
                  idx === highlight && isSelected && "bg-brand-500/25"
                )}
              >
                <span className="min-w-0 truncate">{option.label}</span>
                {isSelected && <span className="material-symbols-outlined shrink-0 text-[18px]">check</span>}
              </button>
            );
          })}
        </div>,
        document.body
      )}
      {error && (
        <p className="text-xs text-red-500 flex items-center gap-1">
          <span className="material-symbols-outlined text-[14px]">error</span>
          {error}
        </p>
      )}
      {hint && !error && <p className="text-xs text-text-muted">{hint}</p>}
    </div>
  );
}
