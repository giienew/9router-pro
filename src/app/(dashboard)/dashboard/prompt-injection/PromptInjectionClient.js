"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Modal from "@/shared/components/Modal";
import Input from "@/shared/components/Input";
import ModelSelectModal from "@/shared/components/ModelSelectModal";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { nodePrefixById, displayBacking } from "@/shared/utils/friendlyBacking";
import { slugVariant, suggestVariantName } from "@/shared/utils/variantNames";
import { getCurrentLocale, onLocaleChange, translate } from "@/i18n/runtime";
import { InjectionTester } from "./InjectExtras";

const API = "/api/prompt-injection";

function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

// ModelSelectModal hands back a model object; be liberal in what we accept.
function modelPickValue(m) {
  if (typeof m === "string") return m;
  return m?.value || m?.name || m?.id || "";
}

// The original 9Router opens its model picker from a plain bordered
// "Select" button (see the CLI tools cards) — same pattern here.
const SELECT_BTN_CLASS =
  "flex h-9 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-xl border border-border bg-surface px-3 text-xs font-medium text-text-main transition-colors hover:border-primary";
const FIELD_CLASS =
  "h-9 w-full min-w-0 rounded-xl border border-border bg-surface px-3 text-[13px] outline-none transition-colors focus:border-primary";

function entryText(entry) {
  if (!entry) return "";
  if (entry.mode === "chat") return (entry.turns || []).map((t) => t.content).join("\n");
  return entry.content || "";
}

function nextRole(turns) {
  if (!turns.length) return "user";
  return turns[turns.length - 1].role === "user" ? "assistant" : "user";
}

// One editor for one prompt. Two modes: a single system prompt, or a
// scripted chat whose turns are injected as fake history.
function InjectEditor({ initial, onSave, onClear, onCancel, saving, clearLabel }) {
  const [mode, setMode] = useState(initial?.mode || "single");
  const [content, setContent] = useState(initial?.content || "");
  const [turns, setTurns] = useState(
    initial?.mode === "chat" && initial.turns?.length
      ? initial.turns
      : [
          { role: "user", content: "" },
          { role: "assistant", content: "" },
        ]
  );
  const [position, setPosition] = useState(initial?.position || "append");
  const [enabled, setEnabled] = useState(initial?.enabled !== false);
  const [emptyWarn, setEmptyWarn] = useState(false);

  useEffect(() => {
    setMode(initial?.mode || "single");
    setContent(initial?.content || "");
    if (initial?.mode === "chat" && initial.turns?.length) setTurns(initial.turns);
    setPosition(initial?.position || "append");
    setEnabled(initial?.enabled !== false);
  }, [initial]);

  const setTurn = (i, content) => {
    setEmptyWarn(false);
    setTurns((ts) => ts.map((t, j) => (j === i ? { ...t, content } : t)));
  };
  const removeTurn = (i) => setTurns((ts) => ts.filter((_, j) => j !== i));
  const addTurn = () => setTurns((ts) => [...ts, { role: nextRole(ts), content: "" }]);

  const text = mode === "chat" ? turns.map((t) => t.content).join("\n") : content;

  const save = () => {
    // An empty save is meaningless: the server treats an empty entry as
    // "no injection", so the old entry would silently vanish while the UI
    // claimed "saved". Block it here and say what to do instead.
    const isEmpty =
      mode === "chat" ? turns.every((t) => !t.content.trim()) : !content.trim();
    if (isEmpty) {
      setEmptyWarn(true);
      return;
    }
    setEmptyWarn(false);
    if (mode === "chat") {
      onSave({ mode: "chat", turns: turns.filter((t) => t.content.trim()), position, enabled });
    } else {
      onSave({ mode: "single", content, position, enabled });
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="seg-track flex gap-1 rounded-full p-1 text-xs">
          <button
            type="button"
            onClick={() => setMode("single")}
            className={`rounded-full px-3 py-1 font-medium transition-colors ${
              mode === "single" ? "bg-primary text-white" : "text-text-muted hover:text-text-main"
            }`}
          >
            Single prompt
          </button>
          <button
            type="button"
            onClick={() => setMode("chat")}
            className={`rounded-full px-3 py-1 font-medium transition-colors ${
              mode === "chat" ? "bg-primary text-white" : "text-text-muted hover:text-text-main"
            }`}
          >
            Chat script
          </button>
        </div>
        <span className="ml-auto text-xs text-text-muted">~{estimateTokens(text)} tokens</span>
      </div>

      {mode === "single" ? (
        <textarea
          value={content}
          onChange={(e) => { setContent(e.target.value); setEmptyWarn(false); }}
          rows={5}
          placeholder={translate("Write the system prompt…")}
          className="w-full resize-y rounded-xl border border-border bg-surface px-3 py-2.5 font-mono text-[12.5px] leading-relaxed outline-none focus:border-primary"
        />
      ) : (
        <>
          <div className="flex flex-col gap-2">
            {turns.map((t, i) => (
              <div key={i} className="flex items-start gap-2">
                <span
                  className={`mt-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                    t.role === "user" ? "bg-surface-3 text-text-muted" : "bg-primary/15 text-primary"
                  }`}
                  title={t.role === "user" ? translate("Your message") : translate("Bot reply")}
                >
                  <span className="material-symbols-outlined text-[16px]">
                    {t.role === "user" ? "person" : "smart_toy"}
                  </span>
                </span>
                <textarea
                  value={t.content}
                  onChange={(e) => setTurn(i, e.target.value)}
                  rows={3}
                  placeholder={t.role === "user" ? translate("Your message…") : translate("The bot's reply…")}
                  className="w-full resize-y rounded-xl border border-border bg-surface px-3 py-2.5 text-[13px] leading-relaxed outline-none focus:border-primary"
                />
                <button
                  type="button"
                  onClick={() => removeTurn(i)}
                  title={translate("Remove turn")}
                  className="mt-2 shrink-0 text-text-muted transition-colors hover:text-red-500"
                >
                  <span className="material-symbols-outlined text-[18px]">close</span>
                </button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={addTurn}
              className="rounded-lg border border-dashed border-border px-3 py-1.5 text-xs font-medium text-text-muted transition-colors hover:border-primary hover:text-primary"
            >
              + Add {nextRole(turns) === "user" ? "your message" : "bot reply"}
            </button>
            <span className="text-xs text-text-muted">
              Injected as past conversation, right before the real chat.
            </span>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {mode === "single" && (
          <div className="seg-track flex gap-1 rounded-full p-1 text-sm">
            <button
              type="button"
              onClick={() => setPosition("append")}
              className={`rounded-full px-3 py-1 font-medium transition-colors ${
                position === "append" ? "bg-primary text-white" : "text-text-muted hover:text-text-main"
              }`}
            >
              Append
            </button>
            <button
              type="button"
              onClick={() => setPosition("prepend")}
              className={`rounded-full px-3 py-1 font-medium transition-colors ${
                position === "prepend" ? "bg-primary text-white" : "text-text-muted hover:text-text-main"
              }`}
            >
              Prepend
            </button>
          </div>
        )}
        <label className="flex cursor-pointer items-center gap-2 text-sm text-text-muted">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 accent-[var(--color-primary)]"
          />
          Enabled
        </label>
        <div className="ml-auto flex gap-2">
          {onCancel && (
            <Button variant="outline" size="sm" onClick={onCancel} disabled={saving}>
              Cancel
            </Button>
          )}
          {onClear && (
            <Button variant="dangerOutline" size="sm" onClick={onClear} disabled={saving}>
              {clearLabel || "Clear"}
            </Button>
          )}
          <Button size="sm" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
      {emptyWarn && (
        <p className="text-xs font-medium text-red-500">
          Write a prompt first — or use {clearLabel || "Clear"} to remove this injection.
        </p>
      )}
    </div>
  );
}

function SectionTitle({ icon, title, children, action, toolbar, info, accent = "#C084FC" }) {
  const [infoOpen, setInfoOpen] = useState(false);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex shrink-0 items-center gap-2 text-[15px] font-semibold uppercase tracking-tight">
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
            style={{ backgroundColor: `${accent}26`, color: accent }}
          >
            <span className="material-symbols-outlined text-[17px]">{icon}</span>
          </span>
          <span className="whitespace-nowrap">{title}</span>
        </h2>
        {info && (
          <button
            type="button"
            onClick={() => setInfoOpen(true)}
            aria-label="Info"
            title={translate("Info")}
            className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-2 hover:text-text-main"
          >
            <span className="material-symbols-outlined text-[19px] leading-none">info</span>
          </button>
        )}
        {toolbar && (
          <div className="ml-auto flex shrink-0 items-center gap-1.5 max-sm:order-3 max-sm:ml-0 max-sm:w-full max-sm:justify-end">
            {toolbar}
          </div>
        )}
        {action && (
          <div className={`${toolbar ? "max-sm:ml-auto" : "ml-auto"} flex shrink-0 items-center gap-1.5`}>{action}</div>
        )}
      </div>
      {children && <p className="mt-1 pl-9 text-xs leading-relaxed text-text-muted">{children}</p>}
      {info && infoOpen && (
        <Modal isOpen onClose={() => setInfoOpen(false)} title={info.title} size="md" bodyClassName="p-4 sm:p-6">
          <div className="flex flex-col gap-3 text-sm leading-relaxed text-text-muted">
            {(info.paras || []).map((p, i) => (
              <p key={i}>{p}</p>
            ))}
            {info.bullets && (
              <ul className="flex list-disc flex-col gap-1 pl-5">
                {info.bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

function EntryBadge({ entry }) {
  if (!entry) return null;
  return (
    <span className="shrink-0 whitespace-nowrap rounded-md bg-surface-3 px-2 py-0.5 text-[11px] font-medium text-text-muted">
      {entry.mode === "chat" ? `Chat · ${entry.turns?.length || 0} turns` : "Single prompt"}
      {entry.enabled === false ? " · off" : ""}
    </span>
  );
}

const actionBtnClass =
  "flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-text-muted transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/5";

// Destructive action with a two-tap confirm: first tap arms it ("Sure?")
// for 3 seconds, second tap actually deletes. No modal, no surprises.
function ConfirmButton({ label, icon, onConfirm, disabled = false }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  if (armed && !disabled) {
    return (
      <button
        type="button"
        onClick={onConfirm}
        disabled={disabled}
        aria-label={translate("Confirm delete")}
        className="flex items-center gap-1 rounded-md bg-red-500 px-2 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-600 disabled:opacity-50"
      >
        <span className="material-symbols-outlined text-[16px]">warning</span>
        Sure?
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => setArmed(true)}
      disabled={disabled}
      aria-label={label || translate("Delete")}
      title={translate("Delete — tap twice to confirm")}
      className="flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-text-muted transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-50"
    >
      <span className="material-symbols-outlined text-[16px]">{icon}</span>
      {label}
    </button>
  );
}

// ------------------------------------------------------------ templates

// Mini template card: name, badges, 2-line preview, tokens + actions.
// One card per carousel slot; equal height so the footer line aligns.
// Single big faint Bootstrap Icons flask deco (MIT), dashboard style.
// Pushed to the right side, bleeding off the edge, tilted a little.
// The tilt drops the flask base below the copy button and the right
// slope stays clear of it, so the button never sits on a stroke.
function FlaskDeco() {
  return (
    <svg aria-hidden="true" data-template-deco="flask" viewBox="0 0 16 16" fill="#C084FC" className="pointer-events-none absolute -right-5 top-[59%] h-24 w-24 -translate-y-1/2 rotate-[14deg]" style={{ opacity: 0.28 }}>
      <path d="M4.5 0a.5.5 0 0 0 0 1H5v5.36L.503 13.717A1.5 1.5 0 0 0 1.783 16h12.434a1.5 1.5 0 0 0 1.28-2.282L11 6.359V1h.5a.5.5 0 0 0 0-1zM10 2H9a.5.5 0 0 0 0 1h1v1H9a.5.5 0 0 0 0 1h1v1H9a.5.5 0 0 0 0 1h1.22l.61 1H10a.5.5 0 1 0 0 1h1.442l.611 1H11a.5.5 0 1 0 0 1h1.664l.611 1H12a.5.5 0 1 0 0 1h1.886l.758 1.24a.5.5 0 0 1-.427.76H1.783a.5.5 0 0 1-.427-.76l4.57-7.48A.5.5 0 0 0 6 6.5V1h4z" />
    </svg>
  );
}

function TemplateCard({ template, copiedId, onCopy, onEdit, onDelete, usageCount = 0, deleting = false }) {
  const isCopied = copiedId === `tpl:${template.id}`;
  return (
    <Card padding="xs" className="relative h-full min-w-0 snap-start overflow-hidden">
      <FlaskDeco />
      <div className="relative flex h-full min-h-[86px] flex-col gap-1">
        <div className="flex items-center gap-2">
          <p title={template.name} className="min-w-0 flex-1 truncate text-xs font-semibold">{template.name}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {template.builtin && (
            <span className="shrink-0 rounded-full bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-400">
              Bawaan
            </span>
          )}
          <EntryBadge entry={template} />
        </div>
        <p className="line-clamp-1 whitespace-pre-wrap break-words font-mono text-[10px] leading-3.5 text-text-muted [overflow-wrap:anywhere]">
          {entryText(template)}
        </p>
        <div className="mt-auto flex items-center justify-between gap-1 border-t border-border-subtle pt-1">
          <span className="min-w-0 truncate text-[10px] text-text-muted">
            ~{estimateTokens(entryText(template))} tokens
            {usageCount > 0 && (
              <>
                {" "}
                · Used by {usageCount} {usageCount === 1 ? "injection" : "injections"}
              </>
            )}
          </span>
          <span className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={onCopy}
              aria-label={translate("Copy prompt text")}
              title={translate("Copy prompt text")}
              className={`relative z-10 flex h-6 w-6 items-center justify-center rounded-md border border-border-subtle bg-surface/90 text-text-muted shadow-sm transition-colors hover:text-primary ${isCopied ? "text-emerald-500 hover:text-emerald-500" : ""}`}
            >
              <span className="material-symbols-outlined text-[14px]">{isCopied ? "check" : "content_copy"}</span>
            </button>
            {!template.builtin && (
              <>
                <button
                  type="button"
                  onClick={onEdit}
                  aria-label={translate("Edit template")}
                  title={translate("Edit template")}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[14px]">edit</span>
                </button>
                <ConfirmButton label="" icon="delete" onConfirm={onDelete} disabled={deleting} />
              </>
            )}
          </span>
        </div>
      </div>
    </Card>
  );
}

// Template carousel: one swipeable row in the existing flat language —
// no glow, no gradient. Phone shows one card plus a peek of the next
// (the peek is the scroll affordance), sm two, lg three. Arrows + dots
// appear only when the row actually overflows; dots collapse to a
// "n / N" counter past 12 pages so the control row never wraps.
function TemplateCarousel({ templates, copiedId, onCopy, onEdit, onDelete, usageCount, deletingId }) {
  const trackRef = useRef(null);
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(1);

  const measure = useCallback(() => {
    const el = trackRef.current;
    if (!el || el.clientWidth === 0) return;
    const pages = Math.max(1, Math.ceil(el.scrollWidth / el.clientWidth));
    setPageCount(pages);
    setPage(Math.min(pages - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth))));
  }, []);

  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure, templates.length]);

  const goTo = (next) => {
    const el = trackRef.current;
    if (!el) return;
    const target = Math.min(pageCount - 1, Math.max(0, next));
    el.scrollTo({ left: target * el.clientWidth, behavior: "smooth" });
  };

  const arrowClass =
    "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-text-muted transition-colors hover:border-primary hover:text-primary disabled:pointer-events-none disabled:opacity-35";

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={trackRef}
        onScroll={measure}
        tabIndex={0}
        role="region"
        aria-label={translate("Templates carousel")}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") { e.preventDefault(); goTo(page + 1); }
          if (e.key === "ArrowLeft") { e.preventDefault(); goTo(page - 1); }
        }}
        // Tray panel + hidden scrollbar: the transparent track used
        // to show a black strip under the cards (scrollbar gutter +
        // card shadow on page bg, owner report 2026-12-22). Dots,
        // arrows and the next-card peek are the scroll affordance.
        className="flex snap-x snap-proximity items-stretch gap-2 overflow-x-auto overscroll-x-contain rounded-[20px] border border-border-subtle bg-surface-2/40 p-2 scroll-pl-2 outline-none [scrollbar-width:none] focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-scrollbar]:hidden"
      >
        {templates.map((t) => (
          <div
            key={t.id}
            className="min-w-0 shrink-0 basis-[64%] snap-start sm:basis-[calc(33.333%-7px)] lg:basis-[calc(25%-8px)]"
          >
            <TemplateCard
              template={t}
              copiedId={copiedId}
              onCopy={() => onCopy(t)}
              onEdit={() => onEdit(t)}
              onDelete={() => onDelete(t)}
              usageCount={usageCount(t)}
              deleting={deletingId === `template-${t.id}`}
            />
          </div>
        ))}
      </div>
      {pageCount > 1 && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => goTo(page - 1)}
            disabled={page === 0}
            aria-label={translate("Previous templates")}
            className={arrowClass}
          >
            <span className="material-symbols-outlined text-[18px]">chevron_left</span>
          </button>
          <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5">
            {pageCount <= 12 ? (
              Array.from({ length: pageCount }, (_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => goTo(i)}
                  aria-label={`${translate("Templates page")} ${i + 1}`}
                  aria-current={i === page || undefined}
                  className={`h-1.5 rounded-full transition-all ${
                    i === page ? "w-5 bg-primary" : "w-1.5 bg-border hover:bg-text-muted"
                  }`}
                />
              ))
            ) : (
              <span className="text-xs tabular-nums text-text-muted">
                {page + 1} / {pageCount}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => goTo(page + 1)}
            disabled={page >= pageCount - 1}
            aria-label={translate("Next templates")}
            className={arrowClass}
          >
            <span className="material-symbols-outlined text-[18px]">chevron_right</span>
          </button>
        </div>
      )}
    </div>
  );
}

// Template editor: a name + the prompt itself. Nothing else — a template
// is library content, not a live setting.
function TemplateModal({ template, onClose, onSave, saving, usages = [] }) {
  const isNew = !template?.id;
  const [name, setName] = useState(template?.name || "");
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={isNew ? translate("New template") : translate("Edit template")}
      size="lg"
      bodyClassName="p-4 sm:p-6"
    >
      <div className="flex flex-col gap-4">
        <Input
          label="Template name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={translate("e.g. Persona — Friendly")}
        />
        <InjectEditor
          key={template?.id || "new"}
          initial={template || null}
          saving={saving}
          onSave={(fields) => onSave({ id: template?.id, name: name.trim(), ...fields })}
        />
        {!isNew && usages.length > 0 && (
          <div className="rounded-lg border border-border bg-surface-2 px-3 py-2.5">
            <p className="mb-1.5 text-sm font-medium">Injections using this template</p>
            <ul className="flex flex-col gap-1">
              {usages.map((u, i) => (
                <li key={i} className="text-xs text-text-muted">
                  {u.label} — {u.mode === "chat" ? `${u.turns} scripted turns` : "single prompt"}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-text-muted">
              Editing this template does not change these injections — they hold their own copy. Re-apply the template to update one.
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ injections
// One coordinate = one injection. A coordinate is a scope (global, or a
// model name) optionally narrowed to one API key.

function coordId(c) {
  if (c.scope === "global") return c.keyId ? `key:${c.keyId}` : "global";
  if (c.scope === "variant") return `variant:${c.name || ""}`;
  if (c.scope === "combo") return `combo:${c.model || ""}`;
  return c.keyId ? `km:${c.keyId}::${c.model}` : `model:${c.model}`;
}

// The shared create/edit form: target coordinate on top, the prompt
// editor below. In create mode the prompt can start from a template.
function InjectionForm({
  initialCoord,
  entryAt,
  keys,
  keyName,
  templates,
  modelOptions,
  combos = [],
  variantNames = [],
  namePicker = true,
  allowTemplateSource,
  saving,
  onSave,
  onClear,
  onCancel,
  // Edit mode (card-inline form): the form edits ONE existing entry.
  // Its content stays bound to that source entry while the target
  // coordinate remains editable as the move destination — changing the
  // name or backing model must move the entry, never wipe it.
  lockSource = false,
}) {
  const [scope, setScope] = useState(initialCoord.scope);
  const [model, setModel] = useState(initialCoord.model || "");
  const [keyId, setKeyId] = useState(initialCoord.keyId || "");
  const [source, setSource] = useState("new"); // new | template
  const [templateId, setTemplateId] = useState("");
  const [customized, setCustomized] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const template = templates.find((t) => t.id === templateId) || null;
  const fromTemplate = allowTemplateSource && source === "template" && template;

  // One prompt, one custom-named model: a variant is a name (no "/")
  // backed by exactly one routed "provider/model". Picking the variant
  // serves that model WITH the prompt; picking the raw model serves it
  // WITHOUT any prompt. A combo target sets that combo's own prompt
  // (pro.27) — it applies to every member of the combo.
  const mainName = model.trim();

  // In edit mode the form is bound to the entry it opened with, captured
  // once at mount. Changing the target only changes the move destination;
  // it must never swap the editor content underneath the user.
  const [sourceEntry] = useState(() =>
    lockSource && entryAt ? entryAt(initialCoord) : null
  );
  // Bound for the whole edit, across scope switches too: changing
  // Variant → Global (or → Combo) is a move destination change, so the
  // editor must keep showing the source entry, never the destination's
  // entry or a blank form that would overwrite the prompt on save.
  const boundToSource = lockSource;
  // Applying a template in edit mode must not silently re-enable a
  // disabled entry: keep the entry being edited's enabled state.
  // In create mode a new entry is enabled (template has no say).
  const templateEnabled = lockSource ? sourceEntry?.enabled !== false : true;

  // The variant's custom name: it IS the coordinate (not a display field).
  // In edit mode it starts at the source variant's name; changing it
  // renames the variant (a move). In add mode typing an existing
  // variant's name loads that variant for editing.
  const [name, setName] = useState(() =>
    lockSource ? initialCoord.name || "" : ""
  );

  // Auto variant name (create mode only): picking a model suggests
  // "<slug>-JB", "-JB2" … when taken. Typing the name by hand stops the
  // auto-fill; clearing it re-arms it. Programmatic setName never fires
  // onChange, so an auto-filled name stays auto-fillable.
  const [nameTouched, setNameTouched] = useState(false);
  useEffect(() => {
    if (scope !== "variant" || lockSource || nameTouched) return;
    const suggestion = suggestVariantName(model, variantNames);
    if (suggestion && suggestion !== name) setName(suggestion);
  }, [model, scope, nameTouched, lockSource, variantNames, name]);

  // R7 locked sampling params for variants (prompt text untouched).
  const [samplingState, setSamplingState] = useState({ temperature: "", top_p: "", max_tokens: "" });
  const [samplingWarn, setSamplingWarn] = useState("");

  const submitEntry = (fields) => {
    // The server drops out-of-range sampling values silently, so an
    // invalid lock would look saved while doing nothing. Block here
    // with the exact ranges the server enforces.
    if (scope === "variant") {
      const bad = [];
      const t = samplingState.temperature;
      const p = samplingState.top_p;
      const m = samplingState.max_tokens;
      if (t !== "" && !(Number.isFinite(Number(t)) && Number(t) >= 0 && Number(t) <= 2)) bad.push("temperature 0–2");
      if (p !== "" && !(Number.isFinite(Number(p)) && Number(p) > 0 && Number(p) <= 1)) bad.push("top_p above 0, at most 1");
      if (m !== "" && !(Number.isInteger(Number(m)) && Number(m) >= 1 && Number(m) <= 1000000)) bad.push("max_tokens a whole number 1–1000000");
      if (bad.length) {
        setSamplingWarn(`Locked sampling out of range: ${bad.join("; ")}. Fix it or clear the field.`);
        return;
      }
      setSamplingWarn("");
    }
    // R7 locked sampling params (variant only): merged into the variant
    // record, never into prompt text. Blank = client default.
    const withSampling = (f) => {
      if (scope !== "variant") return f;
      const sampling = {};
      const t = parseFloat(samplingState.temperature);
      const p = parseFloat(samplingState.top_p);
      const m = parseInt(samplingState.max_tokens, 10);
      if (Number.isFinite(t)) sampling.temperature = t;
      if (Number.isFinite(p)) sampling.top_p = p;
      if (Number.isFinite(m)) sampling.max_tokens = m;
      return { ...f, sampling: Object.keys(sampling).length ? sampling : null };
    };
    if (scope === "variant") {
      onSave(
        { scope, name: name.trim(), model: mainName },
        fromTemplate ? { ...withSampling(fields), templateName: template.name } : withSampling(fields)
      );
      return;
    }
    if (scope === "combo") {
      onSave(
        { scope, model: mainName },
        fromTemplate ? { ...fields, templateName: template.name } : fields
      );
      return;
    }
    onSave(
      { scope, model: mainName, keyId },
      fromTemplate ? { ...fields, templateName: template.name } : fields
    );
  };
  // Add mode: the editor shows the entry that already lives at the chosen
  // coordinate — picking a target is also how you edit it. Edit mode: the
  // editor stays on the source entry; only the destination moves.
  // Combo targets live on the combo itself (pro.27), not in the injection
  // store, so a combo pick loads that combo's stored prompt instead.
  const comboEntry =
    scope === "combo"
      ? (combos.find((c) => c.name === model.trim())?.prompt || null)
      : null;
  const currentEntry =
    scope === "combo"
      ? comboEntry
      : entryAt
        ? entryAt(
            scope === "variant"
              ? { scope, name: name.trim(), model: model.trim() }
              : { scope, model: model.trim(), keyId }
          )
        : null;
  const baseEntry = boundToSource ? sourceEntry : currentEntry;
  // Load the variant's saved sampling params when the variant target changes.
  useEffect(() => {
    if (scope === "variant") {
      const s = baseEntry?.sampling || {};
      setSamplingState({
        temperature: s.temperature ?? "",
        top_p: s.top_p ?? "",
        max_tokens: s.max_tokens ?? "",
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, name]);
  // Memoized: a fresh {...template} object on every render would make
  // InjectEditor's [initial] effect reset the editor while the user
  // types the variant name / sampling fields after customizing a
  // template copy — silently wiping their edits.
  const editorInitial = useMemo(
    () => (fromTemplate ? { ...template, enabled: templateEnabled } : baseEntry),
    [fromTemplate, template, templateEnabled, baseEntry]
  );
  // Editor identity: remount only when the loaded entry actually
  // changes. Keying by the typed coordinate remounted the editor on
  // every name/model keystroke, wiping a prompt written before the
  // target fields were finished. An empty coordinate keeps the stable
  // "new" key; landing on an existing entry loads it (add-mode edit).
  const editorKey = fromTemplate
    ? `tpl-${template.id}`
    : boundToSource
      ? `src-${coordId(initialCoord)}`
      : currentEntry
        ? `coord-${coordId(
            scope === "variant"
              ? { scope, name: name.trim() }
              : scope === "combo"
                ? { scope, model: model.trim() }
                : { scope, model: model.trim(), keyId }
          )}-${currentEntry.updatedAt || ""}`
        : "new";

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-text-muted">Target</span>
          <div className="seg-track flex gap-1 rounded-full p-1 text-sm">
            <button
              type="button"
              onClick={() => setScope("variant")}
              className={`rounded-full px-3 py-2 font-medium transition-colors ${
                scope === "variant" ? "bg-primary text-white" : "text-text-muted hover:text-text-main"
              }`}
            >
              Variant
            </button>
            <button
              type="button"
              onClick={() => setScope("global")}
              className={`rounded-full px-3 py-2 font-medium transition-colors ${
                scope === "global" ? "bg-primary text-white" : "text-text-muted hover:text-text-main"
              }`}
            >
              Global
            </button>
            <button
              type="button"
              onClick={() => setScope("combo")}
              className={`rounded-full px-3 py-2 font-medium transition-colors ${
                scope === "combo" ? "bg-primary text-white" : "text-text-muted hover:text-text-main"
              }`}
            >
              Combo
            </button>
          </div>
        </div>
        {(scope === "variant" || scope === "model" || scope === "combo") && (
          <div className="order-3 flex min-w-0 basis-full gap-2 sm:order-2 sm:basis-auto sm:flex-1">
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={scope === "variant" ? translate("provider/model — backing model, e.g. dahl/deepseek-ai/DeepSeek-V4-Flash-0731") : scope === "combo" ? translate("combo name, e.g. uncensoreds_models") : translate("provider/model")}
              list="pi-model-names"
              className={`${FIELD_CLASS} flex-1 font-mono`}
            />
            {namePicker && (
              <button type="button" onClick={() => setPickerOpen(true)} className={SELECT_BTN_CLASS}>
                Select
              </button>
            )}
          </div>
        )}
        {/* No key narrowing for variant/combo: a variant is its own
            identity and a combo prompt applies to every member — showing
            the select there would promise a per-key scope that the save
            path silently ignores. */}
        {scope !== "variant" && scope !== "combo" && (
        <label className="order-2 flex min-w-[180px] flex-1 flex-col gap-1 sm:order-3 sm:max-w-[240px]">
          <span className="text-xs font-medium text-text-muted">API key (optional)</span>
          <select
            value={keyId}
            onChange={(e) => setKeyId(e.target.value)}
            className={FIELD_CLASS}
          >
            <option value="">{translate("All keys")}</option>
            {keys.map((k) => (
              <option key={k.id} value={k.id}>{keyName(k.id)}</option>
            ))}
          </select>
        </label>
        )}
      </div>

      {scope === "variant" && model.trim() && !model.includes("/") && (
        <p className="-mt-1 text-[11px] leading-snug text-text-muted">
          {combos.some((c) => c.name === model.trim())
            ? `Backing is combo "${model.trim()}" — its members share this prompt, with fallback and rotation.`
            : "Backing must be a provider/model (e.g. dahl/…) or an existing combo name."}
        </p>
      )}

      {scope === "variant" && name.trim().includes("/") && (
        <p className="-mt-1 text-[11px] leading-snug text-text-muted">
          Variant name must not contain "/" — it is a custom name, not a provider/model.
        </p>
      )}

      {scope === "combo" && (
        <p className="-mt-1 text-[11px] leading-snug text-text-muted">
          Sets the combo's prompt for all its members.
        </p>
      )}

      {scope === "variant" && (
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-text-muted">Variant name (required)</span>
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(e.target.value.trim() !== "");
            }}
            placeholder={translate("e.g. dahlunce — this model's custom name")}
            className={`${FIELD_CLASS} font-mono`}
          />
        </label>
      )}

      {scope === "variant" && (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-text-muted">Locked sampling (variant only — blank = client default)</span>
          <div className="flex flex-wrap gap-2">
            <label className="flex flex-1 min-w-[120px] flex-col gap-1">
              <span className="text-[11px] text-text-muted">temperature (0–2)</span>
              <input type="number" step="0.1" min="0" max="2" value={samplingState.temperature} onChange={(e) => setSamplingState((s) => ({ ...s, temperature: e.target.value }))} placeholder={translate("client default")} className={FIELD_CLASS} />
            </label>
            <label className="flex flex-1 min-w-[120px] flex-col gap-1">
              <span className="text-[11px] text-text-muted">top_p (0–1)</span>
              <input type="number" step="0.05" min="0" max="1" value={samplingState.top_p} onChange={(e) => setSamplingState((s) => ({ ...s, top_p: e.target.value }))} placeholder={translate("client default")} className={FIELD_CLASS} />
            </label>
            <label className="flex flex-1 min-w-[120px] flex-col gap-1">
              <span className="text-[11px] text-text-muted">max_tokens</span>
              <input type="number" min="1" value={samplingState.max_tokens} onChange={(e) => setSamplingState((s) => ({ ...s, max_tokens: e.target.value }))} placeholder={translate("client default")} className={FIELD_CLASS} />
            </label>
          </div>
          {samplingWarn && (
            <p className="text-xs font-medium text-red-500">{samplingWarn}</p>
          )}
        </div>
      )}

      {allowTemplateSource && templates.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="seg-track flex gap-1 rounded-full p-1 text-sm">
            <button
              type="button"
              onClick={() => setSource("new")}
              className={`rounded-full px-3 py-1 font-medium transition-colors ${
                source === "new" ? "bg-primary text-white" : "text-text-muted hover:text-text-main"
              }`}
            >
              New prompt
            </button>
            <button
              type="button"
              onClick={() => setSource("template")}
              className={`rounded-full px-3 py-1 font-medium transition-colors ${
                source === "template" ? "bg-primary text-white" : "text-text-muted hover:text-text-main"
              }`}
            >
              From template
            </button>
          </div>
          {source === "template" && (
            <select
              value={templateId}
              onChange={(e) => {
                setTemplateId(e.target.value);
                setCustomized(false);
              }}
              className={`${FIELD_CLASS} sm:w-auto sm:flex-1 sm:max-w-[280px]`}
            >
              <option value="">{translate("— choose a template —")}</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          )}
        </div>
      )}

      {allowTemplateSource && source === "template" && !template ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-2.5 text-sm text-text-muted">
          Choose a template above — its prompt is used exactly as saved.
        </p>
      ) : fromTemplate && !customized ? (
        <div className="flex flex-col gap-3">
          <div className="rounded-lg border border-border bg-surface-2 px-3 py-2.5">
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <EntryBadge entry={template} />
              <span className="text-xs text-text-muted">
                ~{estimateTokens(entryText(template))} tokens
                {template.mode !== "chat" ? ` · ${template.position}` : ""}
              </span>
            </div>
            {template.mode === "chat" ? (
              <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                {(template.turns || []).map((t, i) => (
                  <p key={i} className="line-clamp-2 break-words text-[13px] leading-relaxed text-text-muted [overflow-wrap:anywhere]">
                    <span className="font-semibold text-text-main">{t.role === "user" ? "You" : "Bot"}:</span>{" "}
                    {t.content}
                  </p>
                ))}
              </div>
            ) : (
              <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed text-text-muted [overflow-wrap:anywhere]">
                {template.content}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-text-muted">Used exactly as saved in the template.</span>
            <div className="ml-auto flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setCustomized(true)}>
                Customize
              </Button>
              <Button
                size="sm"
                disabled={saving}
                onClick={() =>
                  submitEntry(
                    template.mode === "chat"
                      ? { mode: "chat", turns: template.turns, position: template.position, enabled: templateEnabled }
                      : { mode: "single", content: template.content, position: template.position, enabled: templateEnabled }
                  )
                }
              >
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {fromTemplate && (
            <p className="text-xs text-text-muted">
              Your customized copy — the template itself stays unchanged.
            </p>
          )}
          <InjectEditor
            key={editorKey}
            initial={editorInitial}
            saving={saving}
            onSave={submitEntry}
            onClear={onClear}
            onCancel={onCancel}
            clearLabel="Delete"
          />
        </>
      )}
      <ModelSelectModal
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(m) => {
          setModel(modelPickValue(m));
          setPickerOpen(false);
        }}
        title={translate("Select model")}
        hideCombos={scope !== "combo" && scope !== "variant"}
        hideInjections
      />
    </div>
  );
}

// ------------------------------------------------------------ page

export default function PromptInjectionClient() {
  const [msg, setMsg] = useState(null);
  const toastTimer = useRef(null);
  const showToast = useCallback((text, type = "success") => {
    setMsg({ text, type });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setMsg(null), 2600);
  }, []);
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);
  const [loading, setLoading] = useState(true);
  // Re-render when the dashboard locale changes, so translate() output
  // refreshes (same pattern as the Token Saver page).
  const [, setLocale] = useState("en");
  useEffect(() => {
    setLocale(getCurrentLocale());
    return onLocaleChange(() => setLocale(getCurrentLocale()));
  }, []);
  const [injectStats, setInjectStats] = useState(null);
  const [global_, setGlobal] = useState(null);
  const [userPrompts, setUserPrompts] = useState({});
  const [variants, setVariants] = useState({});
  const [keyModelPrompts, setKeyModelPrompts] = useState({});
  const [templates, setTemplates] = useState([]);
  const [keys, setKeys] = useState([]);
  const [modelOptions, setModelOptions] = useState([]);
  const [combos, setCombos] = useState([]);
  const [nodePrefixes, setNodePrefixes] = useState({});
  const [saving, setSaving] = useState("");
  const [editingTemplate, setEditingTemplate] = useState(undefined); // undefined=closed, null=new
  const [editingCoordId, setEditingCoordId] = useState(null);
  const [createSaving, setCreateSaving] = useState(false);
  const [createFormKey, setCreateFormKey] = useState(0);
  const [importPreview, setImportPreview] = useState(null); // { data, items } | null

  // Overlapping loads (save → load while a preview-triggered load is in
  // flight) must not let a stale response overwrite fresher state.
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    const fresh = () => seq === loadSeq.current;
    try {
      const [injRes, keyRes, modelsRes, nodesRes, combosRes] = await Promise.all([
        fetch(API),
        fetch("/api/keys"),
        fetch("/api/models"),
        fetch("/api/provider-nodes"),
        fetch("/api/combos"),
      ]);
      if (!fresh()) return;
      // A failed injections/keys fetch is an error, not an empty page:
      // rendering {error} as "no templates, no injections" invites the
      // user to recreate (and overwrite) entries that still exist.
      if (!injRes.ok) throw new Error(`prompt-injection ${injRes.status}`);
      if (!keyRes.ok) throw new Error(`keys ${keyRes.status}`);
      // Usage stats are a convenience, never a load blocker.
      fetch(`${API}/stats?days=14`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (fresh()) setInjectStats(d && typeof d === "object" ? d : null); })
        .catch(() => {});
      const inj = await injRes.json();
      if (!fresh()) return;
      setGlobal(inj.global || null);
      setUserPrompts(inj.userPrompts || {});
      setVariants(inj.variants || {});
      setKeyModelPrompts(inj.keyModelPrompts || {});
      setTemplates(Array.isArray(inj.templates) ? inj.templates : []);
      const keyData = await keyRes.json();
      const list = Array.isArray(keyData?.keys) ? keyData.keys : Array.isArray(keyData) ? keyData : [];
      setKeys(list);
      // Suggestion list for injection targets: routed provider models
      // only. Bare ids never match, so they do not belong in the picker.
      // (Combo targets are picked from the modal's Combos section, not
      // from this list — see the Combo scope in InjectionForm.)
      const names = new Set();
      try {
        const modelsData = await modelsRes.json();
        for (const m of modelsData?.models || []) {
          if (m.routedModel) names.add(m.routedModel);
          if (m.fullModel) names.add(m.fullModel);
        }
      } catch { /* models list is a convenience, not a requirement */ }
      if (fresh()) setModelOptions([...names].sort());
      // Friendly prefixes for variant backings (display only).
      try {
        const nodesData = await nodesRes.json();
        if (fresh()) setNodePrefixes(nodePrefixById(nodesData?.nodes || []));
      } catch { /* labels are a convenience, not a requirement */ }
      // Combo list for the Combo target: name + stored prompt, so picking
      // a combo loads its prompt for editing (2026-11-18, user suggestion).
      try {
        const combosData = await combosRes.json();
        if (fresh()) setCombos(Array.isArray(combosData?.combos) ? combosData.combos : []);
      } catch { if (fresh()) setCombos([]); }
    } catch {
      if (fresh()) showToast("Failed to load prompt injections", "error");
    } finally {
      if (fresh()) setLoading(false);
    }
  }, [showToast]);

  useEffect(() => { load(); }, [load]);

  // Server validation messages (reserved name, combo collision, …) are
  // the actionable part — surface them instead of a generic "Failed".
  const serverError = async (res, fallback) => {
    const data = await res.json().catch(() => null);
    return typeof data?.error === "string" && data.error ? data.error : fallback;
  };

  const put = async (payload, tag, okMsg, { silent = false } = {}) => {
    setSaving(tag);
    try {
      const res = await fetch(API, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(await serverError(res, "Failed to save"));
      if (!silent) showToast(okMsg, "success");
      await load();
      return true;
    } catch (e) {
      if (!silent) showToast(e?.message || "Failed to save", "error");
      return false;
    } finally {
      setSaving("");
    }
  };

  // Returns true when the target is gone. allowMissing treats a 404
  // (already deleted) as success — used by move paths, where "old entry
  // already gone" is exactly the desired end state. silent suppresses
  // the toast for callers that report the combined outcome themselves.
  const del = async (qs, tag, okMsg, { allowMissing = false, silent = false } = {}) => {
    setSaving(tag);
    try {
      const res = await fetch(`${API}?${qs}`, { method: "DELETE" });
      if (!res.ok && !(allowMissing && res.status === 404)) {
        throw new Error(await serverError(res, "Failed to delete"));
      }
      if (!silent) showToast(okMsg, "success");
      await load();
      return true;
    } catch (e) {
      if (!silent) showToast(e?.message || "Failed to delete", "error");
      return false;
    } finally {
      setSaving("");
    }
  };

  const keyName = useCallback(
    (id) => keys.find((k) => k.id === id)?.name || id,
    [keys]
  );

  // ---- coordinates ----
  const entryAt = useCallback(
    (coord) => {
      if (!coord) return null;
      if (coord.scope === "global") {
        return coord.keyId ? userPrompts[coord.keyId] || null : global_;
      }
      if (coord.scope === "variant") {
        if (!coord.name) return null;
        return variants[coord.name] || null;
      }
      if (!coord.model) return null;
      return coord.keyId
        ? keyModelPrompts[coord.keyId]?.[coord.model] || null
        : null;
    },
    [global_, userPrompts, variants, keyModelPrompts]
  );

  const putCoord = (coord, fields) => {
    if (coord.scope === "global") {
      if (coord.keyId) return { payload: { keyId: coord.keyId, ...fields } };
      return { payload: { global: fields } };
    }
    if (coord.scope === "variant") {
      return { payload: { variant: { name: coord.name, model: coord.model, ...fields } } };
    }
    if (coord.keyId) return { payload: { keyId: coord.keyId, model: coord.model, ...fields } };
    return { payload: { model: coord.model, ...fields } };
  };

  const deleteCoord = async (coord, opts = {}) => {
    if (coord.scope === "global" && !coord.keyId) {
      return put({ global: {} }, "global", "Injection deleted", opts);
    }
    if (coord.scope === "global") {
      return del(`keyId=${encodeURIComponent(coord.keyId)}`, coordId(coord), "Injection deleted", opts);
    }
    if (coord.scope === "variant") {
      return del(`variant=${encodeURIComponent(coord.name)}`, coordId(coord), "Injection deleted", opts);
    }
    if (coord.keyId) {
      return del(
        `keyId=${encodeURIComponent(coord.keyId)}&model=${encodeURIComponent(coord.model)}`,
        coordId(coord),
        "Injection deleted",
        opts
      );
    }
    return del(`model=${encodeURIComponent(coord.model)}`, coordId(coord), "Injection deleted", opts);
  };

  // Save an injection at a coordinate. When editing and the coordinate
  // changed, the entry moves: write the new coordinate, delete the old —
  // and refuse to land on a coordinate that already has an injection.
  const saveInjection = async (fromCoord, toCoord, fields) => {
    // Combo target (2026-11-18, user suggestion): a combo's prompt lives
    // on the combo itself (pro.27), not in the injection store — so a
    // combo pick writes to the combos API, not /api/prompt-injection.
    if (toCoord.scope === "combo") {
      const name = (toCoord.model || "").trim();
      const combo = combos.find((c) => c.name === name);
      if (!name || !combo) {
        showToast("Pick a combo first", "error");
        return false;
      }
      // Moving onto a combo that already has a prompt would silently
      // overwrite it — same refusal as every other move destination.
      if (fromCoord && coordId(fromCoord) !== `combo:${name}` && combo.prompt) {
        showToast("That combo already has a prompt — edit it instead", "error");
        return false;
      }
      setSaving(`combo:${name}`);
      try {
        const res = await fetch(`/api/combos/${combo.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: fields }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          showToast(err.error || "Failed to save combo prompt", "error");
          return false;
        }
        // Moving an injection entry onto a combo: drop the old entry.
        // A failed drop leaves a duplicate injection behind, so it is
        // reported, never swallowed under the success toast.
        if (fromCoord && coordId(fromCoord) !== `combo:${name}`) {
          const dropped = await deleteCoord(fromCoord, { allowMissing: true, silent: true });
          if (!dropped) {
            showToast("Combo prompt saved, but the old injection could not be removed — delete it manually", "error");
            await load();
            return false;
          }
        }
        showToast("Combo prompt saved", "success");
        if (fromCoord) setEditingCoordId(null);
        await load();
        return true;
      } catch {
        showToast("Failed to save combo prompt", "error");
        return false;
      } finally {
        setSaving("");
      }
    }
    if (toCoord.scope === "variant") {
      if (!toCoord.name || toCoord.name.includes("/")) {
        showToast("Variant name is required and must not contain \"/\"", "error");
        return false;
      }
      // PATCH-ABCE (C): backing may be a provider/model or an existing
      // combo name (the server re-checks the combo exists).
      if (!toCoord.model || (!toCoord.model.includes("/") && !combos.some((c) => c.name === toCoord.model.trim()))) {
        showToast("Backing model is required — pick a provider/model or an existing combo", "error");
        return false;
      }
    }
    if (toCoord.scope === "model" && !toCoord.model) {
      showToast("Model name is required", "error");
      return false;
    }
    const fromId = fromCoord ? coordId(fromCoord) : null;
    const toId = coordId(toCoord);
    const moving = fromCoord && fromId !== toId;
    if (moving && entryAt(toCoord)) {
      showToast("That target already has an injection — edit it instead", "error");
      return false;
    }
    if (!moving) {
      const { payload } = putCoord(toCoord, fields);
      const ok = await put(payload, toId, "Injection saved");
      if (ok && fromCoord) setEditingCoordId(null);
      return ok;
    }
    setSaving(fromId);
    try {
      const { payload } = putCoord(toCoord, fields);
      const r1 = await fetch(API, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!r1.ok) throw new Error(await serverError(r1, "Failed to save"));
      // Delete the old coordinate directly (no toast of its own), but
      // CHECK it: an unchecked failure leaves the prompt injected at
      // both coordinates while the UI claims a clean move. A 404 means
      // the old entry is already gone — the desired end state.
      let dropRes;
      if (fromCoord.scope === "global" && !fromCoord.keyId) {
        dropRes = await fetch(API, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ global: {} }),
        });
      } else {
        const qs =
          fromCoord.scope === "global"
            ? `keyId=${encodeURIComponent(fromCoord.keyId)}`
            : fromCoord.scope === "variant"
              ? `variant=${encodeURIComponent(fromCoord.name)}`
              : fromCoord.keyId
                ? `keyId=${encodeURIComponent(fromCoord.keyId)}&model=${encodeURIComponent(fromCoord.model)}`
                : `model=${encodeURIComponent(fromCoord.model)}`;
        dropRes = await fetch(`${API}?${qs}`, { method: "DELETE" });
      }
      if (!dropRes.ok && dropRes.status !== 404) {
        showToast("Saved at the new target, but the old injection could not be removed — delete it manually", "error");
        await load();
        return false;
      }
      showToast("Injection saved", "success");
      setEditingCoordId(null);
      await load();
      return true;
    } catch (e) {
      showToast(e?.message || "Failed to save", "error");
      return false;
    } finally {
      setSaving("");
    }
  };


  // Unified rows in stack order: global → key → variant → model+key.
  const rows = [];
  if (global_) rows.push({ coord: { scope: "global" }, entry: global_ });
  for (const keyId of Object.keys(userPrompts).sort((a, b) => keyName(a).localeCompare(keyName(b)))) {
    rows.push({ coord: { scope: "global", keyId }, entry: userPrompts[keyId] });
  }
  for (const name of Object.keys(variants).sort()) {
    rows.push({ coord: { scope: "variant", name, model: variants[name].model }, entry: variants[name] });
  }
  for (const keyId of Object.keys(keyModelPrompts).sort((a, b) => keyName(a).localeCompare(keyName(b)))) {
    for (const model of Object.keys(keyModelPrompts[keyId]).sort()) {
      rows.push({ coord: { scope: "model", model, keyId }, entry: keyModelPrompts[keyId][model] });
    }
  }

  // Fires per coordinate (14d), keyed by coordId; null until stats load.
  const statsByName = injectStats?.totals?.byName || {};

  // Template drift (display only): injections whose provenance stamp
  // names a template. Matched by name, because the stamp is the name.
  const usagesByName = {};
  for (const { coord, entry } of rows) {
    const tn = entry?.templateName;
    if (tn) (usagesByName[tn] ||= []).push({ coord, entry });
  }
  const usageLabel = (coord) => {
    if (coord.scope === "variant") return coord.name;
    if (coord.scope === "global") return coord.keyId ? keyName(coord.keyId) : "Global";
    return coord.keyId ? `${coord.model} · ${keyName(coord.keyId)}` : coord.model;
  };
  const templateUsages = (name) =>
    (usagesByName[name] || []).map(({ coord, entry }) => ({
      label: usageLabel(coord),
      mode: entry.mode,
      turns: entry.turns?.length || 0,
    }));

  const saveTemplate = async (payload) => {
    if (!payload.name) {
      showToast("Template name is required", "error");
      return;
    }
    const ok = await put({ template: payload }, "template", "Template saved");
    if (ok) setEditingTemplate(undefined);
  };

  // Copy feedback follows the base app: the button itself flips to a
  // check + "Copied" for 2s (useCopyToClipboard), right where you tapped.
  const { copied, copy: copyWithFeedback } = useCopyToClipboard(2000);
  const copyName = (name) => copyWithFeedback(name, `name:${name}`);
  const copyPrompt = (entry, id) => copyWithFeedback(entryText(entry), id);

  // ---- Import / Export ----
  const exportInjections = async () => {
    try {
      const res = await fetch(API);
      // Never write an {error} body into a backup file that looks valid.
      if (!res.ok) throw new Error(`export ${res.status}`);
      const data = await res.json();
      // Built-in templates are merged into GET for display; a backup must
      // carry only the user's own templates or import re-saves built-ins
      // as user templates.
      if (Array.isArray(data.templates)) data.templates = data.templates.filter((t) => !t?.builtin);
      const blob = new Blob(
        [JSON.stringify({ app: "9router-pro", kind: "prompt-injections", version: 2, ...data }, null, 2)],
        { type: "application/json" }
      );
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "prompt-injections.json";
      a.click();
      URL.revokeObjectURL(a.href);
    } catch {
      showToast("Export failed", "error");
    }
  };

  const importInjections = async (file) => {
    // A backup is small; a huge file would freeze the tab in JSON.parse.
    if (file.size > 10 * 1024 * 1024) {
      showToast("Import failed — file is larger than 10 MB", "error");
      return;
    }
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      showToast("Import failed — not a valid injections file", "error");
      return;
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      showToast("Import failed — not a valid injections file", "error");
      return;
    }
    let items;
    try {
      items = planImport(data);
    } catch {
      showToast("Import failed — not a valid injections file", "error");
      return;
    }
    if (!items.length) {
      showToast("Nothing to import — the file has no injections or templates", "error");
      return;
    }
    setImportPreview({ data, items });
  };

  // Preview planner: mirrors the apply loop + route validation using only
  // data this page already fetched. Names + coordinates + counts ONLY —
  // prompt text (old or new) is never put in a preview row. Server
  // validation stays authoritative: the final toast counts come from it.
  // opt46 (I1): content predicates shared by planImport (preview) and
  // applyImport (execution) — an entry with no content/turns is EMPTY, and
  // the server treats an empty save as DELETE. The import path must never
  // send such entries, or a preview that says "overwrite" would silently
  // delete live injections.
  const validEntry = (e) => {
    if (!e || typeof e !== "object" || Array.isArray(e)) return false;
    // Chat: at least one turn with real text. Turns that are all blank
    // clean down to an empty entry server-side — sending one would
    // DELETE the live entry at that coordinate (see opt46 note above).
    if (e.mode === "chat") {
      return Array.isArray(e.turns) &&
        e.turns.some((t) => t && (t.role === "user" || t.role === "assistant") && typeof t.content === "string" && t.content.trim().length > 0);
    }
    return typeof e.content === "string" && e.content.trim().length > 0;
  };
  // Import files are untrusted shape-wise: a string where a map/array
  // belongs must degrade to "no items", never throw or iterate chars.
  const asList = (v) => (Array.isArray(v) ? v : []);
  const asMap = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  const legacyName = (entry, model) => {
    const raw = typeof entry?.name === "string" ? entry.name
      : typeof entry?.label === "string" ? entry.label : "";
    return raw.trim() || slugVariant(model);
  };
  const validVariant = (name, model) => {
    const n = typeof name === "string" ? name.trim() : "";
    // PATCH-ABCE (C): backing may be a provider/model or an existing
    // combo name.
    return !!n && n.length <= 80 && !n.includes("/") && n !== "global" && n !== "user" &&
      typeof model === "string" && model.trim() &&
      (model.includes("/") || combos.some((c) => c.name === model.trim()));
  };
  const planImport = (data) => {
    const items = [];
    const knownKey = (id) => keys.some((k) => k.id === id);
    if (data.global) {
      items.push(validEntry(data.global)
        ? { coord: "Global", name: "Global", action: global_ ? "overwrite" : "new" }
        : { coord: "Global", name: "Global", action: "skip", reason: "Invalid entry" });
    }
    // Legacy files call templates "presets" — both are accepted.
    for (const template of asList(data.templates).length ? asList(data.templates) : asList(data.presets)) {
      const { targets, ...rest } = template || {};
      const name = typeof rest.name === "string" ? rest.name.trim() : "";
      if (!name || !validEntry(rest)) {
        items.push({ coord: "Template", name: name || "—", action: "skip", reason: "Invalid entry" });
        continue;
      }
      items.push({ coord: "Template", name, action: templates.some((t) => t.name === name) ? "overwrite" : "new" });
    }
    for (const [name, entry] of Object.entries(asMap(data.variants))) {
      if (!validVariant(name, entry?.model) || !validEntry(entry)) {
        items.push({ coord: "Variant", name: name || "—", action: "skip", reason: "Invalid entry" });
        continue;
      }
      items.push({ coord: "Variant", name, action: variants[name] ? "overwrite" : "new" });
    }
    // Legacy backups carry model-coordinate entries: they become
    // variants (name from the old label, else derived from the model).
    for (const [model, entry] of Object.entries(asMap(data.prompts))) {
      const { name: _n, label: _l, ...rest } = entry || {};
      const name = legacyName(entry, model);
      if (!validVariant(name, model) || !validEntry(rest)) {
        items.push({ coord: "Variant", name: name || "—", action: "skip", reason: "Invalid entry" });
        continue;
      }
      items.push({ coord: "Variant", name, action: variants[name] ? "overwrite" : "new" });
    }
    for (const [keyId, entry] of Object.entries(asMap(data.userPrompts))) {
      if (!knownKey(keyId)) {
        items.push({ coord: "API key", name: keyName(keyId), action: "skip", reason: "Unknown API key" });
        continue;
      }
      if (!validEntry(entry)) {
        items.push({ coord: "API key", name: keyName(keyId), action: "skip", reason: "Invalid entry" });
        continue;
      }
      items.push({ coord: "API key", name: keyName(keyId), action: userPrompts[keyId] ? "overwrite" : "new" });
    }
    for (const [keyId, models] of Object.entries(asMap(data.keyModelPrompts))) {
      if (!knownKey(keyId)) {
        items.push({ coord: "API key", name: keyName(keyId), action: "skip", reason: "Unknown API key" });
        continue;
      }
      for (const [model, entry] of Object.entries(asMap(models))) {
        if (!validEntry(entry)) {
          items.push({
            coord: "Model + Key", name: `${keyName(keyId)} · ${model}`,
            action: "skip", reason: "Invalid entry",
          });
          continue;
        }
        items.push({
          coord: "Model + Key", name: `${keyName(keyId)} · ${model}`,
          action: keyModelPrompts[keyId]?.[model] ? "overwrite" : "new",
        });
      }
    }
    return items;
  };

  // Apply loop, unchanged from before the preview step: per-item PUTs
  // through the same route (merge per coordinate, server validation
  // authoritative), then the same toast + reload.
  const applyImport = async (data) => {
    let applied = 0;
    let skipped = 0;
    try {
      const send = async (payload) => {
        // Per-item failure (network drop mid-import) counts as skipped
        // and the loop continues; aborting here would leave earlier
        // items applied with no count and a stale page.
        try {
          const res = await fetch(API, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          if (res.ok) applied++; else skipped++;
        } catch {
          skipped++;
        }
      };
      if (data.global) {
        // opt46 (I1): never send an empty entry — the server deletes on
        // empty save, so an empty import entry must be skipped, not sent.
        if (validEntry(data.global)) await send({ global: data.global });
        else skipped++;
      }
      // Legacy files call templates "presets" — both are accepted.
      for (const template of asList(data.templates).length ? asList(data.templates) : asList(data.presets)) {
        const { targets, ...rest } = template || {};
        const tName = typeof rest.name === "string" ? rest.name.trim() : "";
        if (!tName || !validEntry(rest)) { skipped++; continue; }
        await send({ template: rest });
      }
      for (const [name, entry] of Object.entries(asMap(data.variants))) {
        if (!validVariant(name, entry?.model) || !validEntry(entry)) { skipped++; continue; }
        await send({ variant: { ...entry, name } });
      }
      // Legacy backups carry model-coordinate entries: they become
      // variants (name from the old label, else derived from the model).
      for (const [model, entry] of Object.entries(asMap(data.prompts))) {
        const { name: _n, label: _l, ...rest } = entry || {};
        const name = legacyName(entry, model);
        if (!validVariant(name, model) || !validEntry(rest)) { skipped++; continue; }
        await send({ variant: { ...rest, name, model } });
      }
      for (const [keyId, entry] of Object.entries(asMap(data.userPrompts))) {
        if (!keys.some((k) => k.id === keyId) || !validEntry(entry)) { skipped++; continue; }
        await send({ keyId, ...entry });
      }
      for (const [keyId, models] of Object.entries(asMap(data.keyModelPrompts))) {
        if (!keys.some((k) => k.id === keyId)) { skipped++; continue; }
        for (const [model, entry] of Object.entries(asMap(models))) {
          if (!validEntry(entry)) { skipped++; continue; }
          await send({ keyId, model, ...entry });
        }
      }
      showToast(
        `Imported ${applied} item(s)${skipped ? `, ${skipped} skipped` : ""}`,
        applied > 0 ? "success" : "error"
      );
    } catch {
      showToast(
        applied > 0
          ? `Import stopped partway — ${applied} item(s) applied, ${skipped} skipped`
          : "Import failed — not a valid injections file",
        "error"
      );
    } finally {
      await load();
    }
  };

  // ---- Stack Preview — re-runs automatically on any change ----
  const [pvModel, setPvModel] = useState("");
  const [pvKeyId, setPvKeyId] = useState("");
  const [pvStack, setPvStack] = useState(null);
  const [pvPickerOpen, setPvPickerOpen] = useState(false);
  const pvSeq = useRef(0);
  const runPreview = useCallback(async () => {
    const seq = ++pvSeq.current;
    try {
      const qs = new URLSearchParams({ preview: "1", model: pvModel, keyId: pvKeyId });
      const res = await fetch(`${API}?${qs}`);
      if (!res.ok) throw new Error(`preview ${res.status}`);
      const data = await res.json();
      // Typing fires overlapping previews; only the latest may paint,
      // or a slow earlier answer overwrites the current model stack.
      if (seq === pvSeq.current) setPvStack(Array.isArray(data.stack) ? data.stack : []);
    } catch {
      if (seq === pvSeq.current) showToast("Preview failed", "error");
    }
  }, [pvModel, pvKeyId, showToast]);

  useEffect(() => {
    if (loading) return;
    const t = setTimeout(runPreview, 400);
    return () => clearTimeout(t);
  }, [runPreview, loading, global_, userPrompts, variants, keyModelPrompts]);

  // Main list first: variants + Global. Per-key and model + key targets
  // fold into "More targets" so the main list stays focused on variants.
  const mainRows = rows.filter(
    (r) => r.coord.scope === "variant" || (r.coord.scope === "global" && !r.coord.keyId)
  );
  const foldedRows = rows.filter(
    (r) => (r.coord.scope === "global" && r.coord.keyId) || r.coord.scope === "model"
  );

  // One row card, shared by the main list and the folded targets below.
  const renderRow = ({ coord, entry }) => {
                const id = coordId(coord);
                const isEditing = editingCoordId === id;
                return (
                  <Card key={id} padding="sm" className={entry.enabled === false ? "opacity-70" : ""}>
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center gap-2">
                        {coord.scope === "global" ? (
                          <p className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold">
                            <span className="material-symbols-outlined text-[18px] text-text-muted">public</span>
                            Global
                          </p>
                        ) : coord.scope === "variant" ? (
                          <div className="min-w-0 flex-1">
                            <p title={coord.name} className="truncate text-sm font-semibold text-text-main">{coord.name}</p>
                            <p title={displayBacking(coord.model, nodePrefixes)} className="truncate font-mono text-[12px] text-primary">{displayBacking(coord.model, nodePrefixes)}</p>
                          </div>
                        ) : (
                          <p title={coord.model} className="min-w-0 flex-1 truncate font-mono text-[13px] text-primary">{coord.model}</p>
                        )}
                        <EntryBadge entry={entry} />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-xs text-text-muted">
                          ~{estimateTokens(entryText(entry))} tokens
                        </span>
                        <span className="flex items-center gap-1 text-xs text-text-muted">
                          <span className="material-symbols-outlined text-[14px]">key</span>
                          {coord.keyId ? keyName(coord.keyId) : "All keys"}
                        </span>
                        {entry.templateName && (
                          <span className="text-xs text-text-muted">from template “{entry.templateName}”</span>
                        )}
                        {injectStats !== null && (coord.scope === "variant" || (statsByName[coordId(coord)]?.fires || 0) > 0) && (
                          <span className="text-xs text-text-muted">
                            {statsByName[coordId(coord)]?.fires || 0} fires · 14d
                          </span>
                        )}
                        <span className="ml-auto flex shrink-0 items-center gap-0.5">
                        {coord.scope === "variant" && (
                          <button
                            type="button"
                            onClick={() => copyName(coord.name)}
                            title={translate("Copy name")}
                            className={`${actionBtnClass} ${copied === `name:${coord.name}` ? "text-emerald-500 hover:text-emerald-500" : ""}`}
                          >
                            <span className="material-symbols-outlined text-[16px]">
                              {copied === `name:${coord.name}` ? "check" : "content_copy"}
                            </span>
                            {copied === `name:${coord.name}` ? "Copied" : "Copy"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setEditingCoordId(isEditing ? null : id)}
                          title={translate(isEditing ? "Cancel" : "Edit")}
                          className={actionBtnClass}
                        >
                          <span className="material-symbols-outlined text-[16px]">
                            {isEditing ? "close" : "edit"}
                          </span>
                          {isEditing ? "Cancel" : "Edit"}
                        </button>
                        <ConfirmButton
                          label="Delete"
                          icon="delete"
                          onConfirm={() => deleteCoord(coord)}
                          disabled={saving === id}
                        />
                        </span>
                      </div>
                    </div>
                    {isEditing && (
                      <div className="mt-3 border-t border-border-subtle pt-3">
                        <InjectionForm
                          key={`${id}-${entry.updatedAt || ""}`}
                          initialCoord={coord}
                          entryAt={entryAt}
                          keys={keys}
                          keyName={keyName}
                          modelOptions={modelOptions}
                          combos={combos}
                          variantNames={Object.keys(variants)}
                          templates={templates}
                          allowTemplateSource
                          lockSource
                          saving={saving === id}
                          onSave={(newCoord, fields) => saveInjection(coord, newCoord, fields)}
                          onClear={() => deleteCoord(coord)}
                          onCancel={() => setEditingCoordId(null)}
                        />
                      </div>
                    )}
                  </Card>
                );
  };

  return (
    <>
      {msg && (
        <div className="fixed bottom-5 left-1/2 z-50 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2">
          <p className={`rounded-lg border border-border-subtle bg-surface px-4 py-2.5 text-sm shadow-[var(--shadow-elev)] ${msg.type === "error" ? "text-red-400" : msg.type === "info" ? "text-text-muted" : "text-emerald-400"}`}>
            {msg.text}
          </p>
        </div>
      )}

      <datalist id="pi-model-names">
        {modelOptions.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>

      {loading ? (
        <p className="mx-auto w-full max-w-5xl px-3 pt-3 text-sm text-text-muted sm:px-5 sm:pt-4">Loading…</p>
      ) : (
        <>
          <section className="mx-auto mb-4 flex w-full max-w-5xl scroll-mt-6 flex-col gap-2 px-3 pt-3 sm:px-5 sm:pt-4">
            <SectionTitle
              icon="edit_note"
              accent="#C084FC"
              title={translate("Templates")}
              info={{
                title: "How Templates work",
                paras: [
                  "A template is a saved prompt in your library. It never runs on its own and has no target — it is just content, ready to reuse.",
                  "When you create an injection From template, the prompt is copied into that injection. Editing the injection afterwards does not change the template, and editing the template does not change injections already made from it.",
                ],
                bullets: [
                  "Good for: a persona you reuse across several models.",
                  "Good for: a prompt you are still drafting — keep it here until it is ready to attach.",
                  "To change a prompt everywhere, edit the template, then re-apply it to each injection.",
                ],
              }}
              toolbar={
                <>
                  <Button variant="outline" size="sm" icon="download" onClick={exportInjections} className="shrink-0 whitespace-nowrap">
                    Export
                  </Button>
                  <label className="inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full border border-border px-3 text-xs font-semibold text-text-main transition-all duration-150 hover:border-brand-500/40 hover:bg-surface-2 active:scale-[0.97]">
                    <span className="material-symbols-outlined text-[18px]">upload</span> Import
                    <input
                      type="file"
                      accept="application/json"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.[0]) importInjections(e.target.files[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </>
              }
              action={
                <>
                  <a
                    href="https://github.com/togg53192-cmd/jailbreaks"
                    target="_blank"
                    rel="noopener"
                    title="Referensi prompt"
                    aria-label="Referensi prompt"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border text-text-muted transition-colors hover:text-text-main"
                  >
                    <span className="material-symbols-outlined text-[18px]">open_in_new</span>
                  </a>
                  <Button size="sm" icon="add" onClick={() => setEditingTemplate(null)} className="shrink-0 whitespace-nowrap">
                    {translate("New template")}
                  </Button>
                </>
              }
            />
            {templates.length === 0 ? (
              <>
                <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-6 text-center">
                  <span aria-hidden="true" className="material-symbols-outlined max-w-full overflow-hidden text-[28px] leading-none text-text-muted">bookmarks</span>
                  <p className="text-sm text-text-muted">
                    No templates yet — save a prompt you reuse.
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-surface px-4 py-3 text-sm text-text-muted">
                  {translate("Don't have a prompt yet? Browse prompt references at")}{" "}
                  <a href="https://github.com/togg53192-cmd/jailbreaks" target="_blank" rel="noopener" className="font-medium text-primary hover:underline">
                    github.com/togg53192-cmd/jailbreaks
                  </a>
                </div>
              </>
            ) : (
              <TemplateCarousel
                templates={templates}
                copiedId={copied}
                onCopy={(t) => copyPrompt(t, `tpl:${t.id}`)}
                onEdit={(t) => setEditingTemplate(t)}
                onDelete={(t) => del(`templateId=${encodeURIComponent(t.id)}`, `template-${t.id}`, "Template deleted")}
                usageCount={(t) => (usagesByName[t.name] || []).length}
                deletingId={saving}
              />
            )}
          </section>

          <section className="mx-auto mb-4 flex w-full max-w-5xl flex-col gap-2 px-3 sm:px-5">
            <SectionTitle
              icon="input"
              accent="#F472B6"
              title={translate("Injections")}
              info={{
                title: "How Injections work",
                paras: [
                  "An injection attaches one prompt to one target: a custom variant name, or Global (every request), optionally narrowed to a single API key.",
                  "A variant is a custom name backed by exactly one provider/model. Picking the variant serves that model WITH the prompt; picking the raw model serves it WITHOUT any prompt — the original model name is never disturbed by an injection.",
                  "When a request arrives, matching injections stack least → most specific: Global → Key → Variant → Model + Key. A variant pick suppresses the model scopes: the variant is a different model identity, so the raw model's prompt must never leak into it.",
                ],
                bullets: [
                  "Single prompt — one system prompt, appended or prepended to the request's system text.",
                  "Chat script — scripted user/assistant turns inserted as if that conversation already happened.",
                  "One target holds exactly one injection; saving again replaces it.",
                  "A variant's name routes directly to its backing model — no combo is created for it, and the Combos page shows only combos you made yourself.",
                  "Renaming a variant moves its prompt; deleting it removes the variant only.",
                  "Model + Key targets still exist for per-key overrides on a raw model.",
                ],
              }}
            />
            <Card>
              <p className="mb-3 text-sm font-semibold uppercase">New injection</p>
              <InjectionForm
                key={createFormKey}
                initialCoord={{ scope: "variant", name: "", model: "" }}
                entryAt={entryAt}
                keys={keys}
                keyName={keyName}
                templates={templates}
                modelOptions={modelOptions}
                combos={combos}
                variantNames={Object.keys(variants)}
                allowTemplateSource
                saving={createSaving}
                onSave={async (coord, fields) => {
                  setCreateSaving(true);
                  try {
                    const ok = await saveInjection(null, coord, fields);
                    if (ok) setCreateFormKey((k) => k + 1);
                  } finally {
                    setCreateSaving(false);
                  }
                }}
              />
            </Card>
            <div className="pt-1">
              <SectionTitle icon="skull" accent="#FBBF24" title="LIST JAILBREAK MODEL" />
            </div>
            {/* Injection list scrolls in its own container so a long
                list never stretches the page. Editing a row lifts the
                cap so the tall form is never trapped in nested scroll.
                The tray background + symmetric padding keep the scroll
                gutter and the gaps between cards blended into one
                panel instead of a black strip down the left side
                (owner report 2026-12-22). */}
            <div
              data-injection-list
              className={`custom-scrollbar flex flex-col gap-2 overscroll-contain rounded-[20px] border border-border-subtle bg-surface-2/40 p-2 [scrollbar-gutter:stable] ${
                editingCoordId ? "" : "max-h-[26rem] overflow-y-auto sm:max-h-[34rem]"
              }`}
            >
              {mainRows.map(renderRow)}
              {foldedRows.length > 0 && (
                <details className="group" open={mainRows.length === 0}>
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 py-2 text-sm font-medium text-text-muted transition-colors hover:text-text-main">
                    <span className="material-symbols-outlined text-[18px] transition-transform group-open:rotate-90">chevron_right</span>
                    {translate("More targets")} ({foldedRows.length})
                  </summary>
                  <div className="flex flex-col gap-2">
                    {foldedRows.map(renderRow)}
                  </div>
                </details>
              )}
              {rows.length === 0 && (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-6 text-center">
                  <span className="material-symbols-outlined text-[28px] text-text-muted">input</span>
                  <p className="text-sm text-text-muted">{translate("No injections yet — create one above.")}</p>
                </div>
              )}
            </div>
          </section>

          <section className="mx-auto mb-4 flex w-full max-w-5xl flex-col gap-2 px-3 sm:px-5">
            <SectionTitle
              icon="layers"
              accent="#2DD4BF"
              title={translate("Stack preview")}
              info={{
                title: "How Stack Preview works",
                paras: [
                  "Stack Preview shows exactly which injections one request would receive, in stacking order — without sending anything. No model is called and nothing is billed.",
                  "Type a model name or pick one with Select, optionally choose an API key, and the list updates automatically.",
                ],
                bullets: [
                  "Verify a new injection lands on the right model and key.",
                  "See everything stacked on a model when it behaves unexpectedly.",
                  "Catch a misspelled model name — no match means no injection.",
                ],
              }}
            />
            <Card>
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_auto_180px]">
                  <input
                    value={pvModel}
                    onChange={(e) => setPvModel(e.target.value)}
                    placeholder={translate("provider/model — e.g. dahl/deepseek-ai/DeepSeek-V4-Flash-0731")}
                    list="pi-model-names"
                    className={`${FIELD_CLASS} flex-1 font-mono`}
                  />
                  <button type="button" onClick={() => setPvPickerOpen(true)} className={SELECT_BTN_CLASS}>
                    Select
                  </button>
                  <select
                    value={pvKeyId}
                    onChange={(e) => setPvKeyId(e.target.value)}
                    className={`${FIELD_CLASS} col-span-2 sm:col-span-1`}
                  >
                    <option value="">{translate("No key")}</option>
                    {keys.map((k) => (
                      <option key={k.id} value={k.id}>{keyName(k.id)}</option>
                    ))}
                  </select>
                </div>
                <ModelSelectModal
                  isOpen={pvPickerOpen}
                  onClose={() => setPvPickerOpen(false)}
                  onSelect={(m) => {
                    setPvModel(modelPickValue(m));
                    setPvPickerOpen(false);
                  }}
                  title={translate("Select model")}
                />
                {pvStack === null ? (
                  <p className="text-sm text-text-muted">…</p>
                ) : pvStack.length === 0 ? (
                  <p className="text-sm text-text-muted">This request receives no injection.</p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {pvStack.map((item, i) => (
                      <div key={i} className="flex items-start gap-2 rounded-lg bg-surface-2 px-3 py-2">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-bold text-primary">
                          {i + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="break-all font-mono text-xs font-semibold text-primary">{item.name}</p>
                          <p className="line-clamp-2 break-words text-xs text-text-muted [overflow-wrap:anywhere]">
                            {item.mode === "chat"
                              ? `${item.turns?.length || 0} scripted turns`
                              : item.text}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          </section>

          <section className="mx-auto mb-4 flex w-full max-w-5xl flex-col gap-2 px-3 sm:px-5">
            <SectionTitle
              icon="science"
              accent="#60A5FA"
              title={translate("Injection tester")}
              info={{
                title: "How the Injection Tester works",
                paras: [
                  "The tester sends a real prompt through this router's /v1 endpoint using the client key you pick, to the model you pick — exactly like a real client request, injections included.",
                  "Single tests one model. VS sends the same prompt to two models side by side, so you can compare a model with an injection against one without.",
                  "The verdict badge reads the opening of the reply: REFUSED when it starts with a refusal, ANSWERED otherwise. It is a heuristic — the raw reply under it is what counts.",
                ],
                bullets: [
                  "The chosen key's token quotas and rate limits apply, just like a real request.",
                  "The preset chips fill the prompt box with common test asks — or type any prompt of your own.",
                ],
              }}
            />
            <Card>
              <InjectionTester keys={keys} />
            </Card>
          </section>

        </>
      )}

      {editingTemplate !== undefined && (
        <TemplateModal
          template={editingTemplate}
          onClose={() => setEditingTemplate(undefined)}
          onSave={saveTemplate}
          saving={saving === "template"}
          usages={editingTemplate?.name ? templateUsages(editingTemplate.name) : []}
        />
      )}

      {importPreview && (
        <Modal
          isOpen
          onClose={() => setImportPreview(null)}
          title={translate("Import preview")}
          size="lg"
          bodyClassName="p-4 sm:p-6"
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setImportPreview(null)}>
                {translate("Cancel")}
              </Button>
              <Button
                size="sm"
                onClick={async () => {
                  const { data } = importPreview;
                  setImportPreview(null);
                  await applyImport(data);
                }}
              >
                {translate("Import")} ({importPreview.items.filter((i) => i.action !== "skip").length})
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <p className="text-sm text-text-muted">
              {translate("Review what will change before anything is applied. Skipped items will not be sent.")}
            </p>
            <ul className="flex flex-col gap-1.5">
              {importPreview.items.map((item, i) => (
                <li key={i} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3 py-2">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{item.name}</span>
                    <span className="block text-xs text-text-muted">{item.coord}</span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      item.action === "new"
                        ? "bg-emerald-500/10 text-emerald-500"
                        : item.action === "overwrite"
                          ? "bg-amber-500/10 text-amber-500"
                          : "bg-surface-2 text-text-muted"
                    }`}
                  >
                    {item.action === "new"
                      ? translate("New")
                      : item.action === "overwrite"
                        ? translate("Overwrite")
                        : `${translate("Skipped")}${item.reason ? ` · ${translate(item.reason)}` : ""}`}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-text-muted">{translate("Server validation still applies")}</p>
          </div>
        </Modal>
      )}
    </>
  );
}
