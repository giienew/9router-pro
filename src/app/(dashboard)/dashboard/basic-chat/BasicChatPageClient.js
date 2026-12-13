"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, ConfirmModal, ModelSelectModal } from "@/shared/components";
import {
  BASIC_CHAT_LIMITS,
  buildRequestMessages,
  extractUpstreamError,
  readStreamChunk,
  sanitizeSessions,
  stripSessionsForStorage,
} from "@/lib/basicChat";

const STORAGE_KEYS = {
  sessions: "basic-chat.sessions",
  activeSessionId: "basic-chat.activeSessionId",
  model: "basic-chat.model",
  legacyProviderId: "basic-chat.activeProviderId",
  apiKeyId: "basic-chat.apiKeyId",
  draft: "basic-chat.draft",
};

function createId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `chat_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function safeParse(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function formatRelativeTime(value) {
  const time = new Date(value).getTime();
  if (!value || Number.isNaN(time)) return "Now";
  const diffMinutes = Math.max(1, Math.round((Date.now() - time) / 60000));
  if (diffMinutes < 60) return `${diffMinutes}m`;
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h`;
  return `${Math.round(diffHours / 24)}d`;
}

function makeSessionTitle(text = "") {
  const normalized = String(text).replace(/\s+/g, " ").trim();
  if (!normalized) return "New chat";
  return normalized.length > 52 ? `${normalized.slice(0, 52).trimEnd()}…` : normalized;
}

function newSession(model) {
  const now = new Date().toISOString();
  return {
    id: createId(),
    title: "New chat",
    providerId: model?.value?.includes("/") ? model.value.split("/")[0] : "",
    providerName: "",
    modelId: model?.value || "",
    modelName: model?.name || "",
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function loadInitialState() {
  const empty = { sessions: [], activeSessionId: "", selectedModel: null, activeApiKeyId: "", draft: "" };
  if (typeof window === "undefined") return empty;
  try {
    const sessions = sanitizeSessions(safeParse(globalThis.localStorage.getItem(STORAGE_KEYS.sessions), []));
    const savedSessionId = globalThis.localStorage.getItem(STORAGE_KEYS.activeSessionId) || "";
    const activeSession = sessions.find((session) => session.id === savedSessionId) || sessions[0] || null;
    const savedModel = safeParse(globalThis.localStorage.getItem(STORAGE_KEYS.model), null);
    const selectedModel = savedModel?.value
      ? { value: String(savedModel.value), name: String(savedModel.name || savedModel.value) }
      : activeSession?.modelId
        ? { value: activeSession.modelId, name: activeSession.modelName || activeSession.modelId }
        : null;
    return {
      sessions,
      activeSessionId: activeSession?.id || "",
      selectedModel,
      activeApiKeyId: globalThis.localStorage.getItem(STORAGE_KEYS.apiKeyId) || "",
      draft: (globalThis.localStorage.getItem(STORAGE_KEYS.draft) || "")
        .slice(0, BASIC_CHAT_LIMITS.maxMessageChars),
    };
  } catch {
    return empty;
  }
}

function isUsableKey(key) {
  if (!key?.id || key.isActive === false) return false;
  if (!key.expiresAt) return true;
  const expiry = new Date(key.expiresAt).getTime();
  return Number.isNaN(expiry) || expiry > Date.now();
}

async function fileToDataUrl(file) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

export default function BasicChatPageClient() {
  const [initial] = useState(loadInitialState);
  const [sessions, setSessions] = useState(initial.sessions);
  const [activeSessionId, setActiveSessionId] = useState(initial.activeSessionId);
  // The picker is the shared ModelSelectModal (same component, search,
  // grouping and model values as "Add Model to Combo"); the selection is
  // just the value it hands back — a provider model, combo, custom model
  // or injection name, all callable through /v1 the same way.
  const [selectedModel, setSelectedModel] = useState(initial.selectedModel);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelAliases, setModelAliases] = useState({});
  const [apiKeys, setApiKeys] = useState([]);
  const [keysState, setKeysState] = useState("loading"); // loading | ready | error
  const [keysUnusable, setKeysUnusable] = useState(false);
  const [activeApiKeyId, setActiveApiKeyId] = useState(initial.activeApiKeyId);
  const [draft, setDraft] = useState(initial.draft);
  const [attachments, setAttachments] = useState([]);
  const [isSending, setIsSending] = useState(false);
  const [streamingMessageId, setStreamingMessageId] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [chatError, setChatError] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [copiedMessageId, setCopiedMessageId] = useState("");
  const fileInputRef = useRef(null);
  const abortRef = useRef(null);
  const sendingRef = useRef(false);
  const historyRef = useRef(null);
  const scrollRef = useRef(null);
  const stickToBottomRef = useRef(true);
  const textareaRef = useRef(null);
  const storageWarnedRef = useRef(false);

  useEffect(() => {
    // Superseded by basic-chat.model when the picker became the shared modal.
    try { globalThis.localStorage.removeItem(STORAGE_KEYS.legacyProviderId); } catch { /* ignore */ }
  }, []);

  // Abort any in-flight stream on unmount so navigation away does not keep
  // the upstream generation (and its cost) running.
  useEffect(() => () => abortRef.current?.abort(), []);

  // API keys for sending: Basic Chat talks to the router through the
  // server-side proxy POST /api/basic-chat/completions, which runs the
  // request with the internal service token (same pattern as the
  // prompt-injection tester). Router keys are hashed at rest and /api/keys
  // only returns keyMasked/last4, so the browser never holds a usable raw
  // key — the picker below works off key id + name, and the send carries
  // only keyId.
  const [keysReload, setKeysReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/keys", { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !Array.isArray(data.keys)) {
          throw new Error(data?.error || `Failed to load API keys (${res.status})`);
        }
        if (cancelled) return;
        const usable = data.keys.filter(isUsableKey);
        setApiKeys(usable);
        setKeysUnusable(data.keys.length > 0 && usable.length === 0);
        setKeysState("ready");
        setActiveApiKeyId((current) => (
          usable.some((key) => key.id === current) ? current : usable[0]?.id || ""
        ));
      } catch (error) {
        if (cancelled) return;
        // Distinguish "no keys" from "could not load" — the old code showed
        // "create a key first" for both, even when keys existed.
        setKeysState("error");
        setChatError(error?.message || "Failed to load API keys.");
      }
    })();
    return () => { cancelled = true; };
  }, [keysReload]);

  // Same alias source the combo editor feeds ModelSelectModal, fetched when
  // the picker opens so it cannot go stale while the page sits open.
  useEffect(() => {
    if (!modelPickerOpen) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/models/alias", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        if (!cancelled && data.aliases && typeof data.aliases === "object") {
          setModelAliases(data.aliases);
        }
      } catch (error) {
        // Aliases only enrich the picker; the catalog still loads without.
        console.warn("Unable to load model aliases for Basic Chat picker:", error);
      }
    })();
    return () => { cancelled = true; };
  }, [modelPickerOpen]);

  useEffect(() => {
    if (!historyOpen) return undefined;
    const handleClickOutside = (event) => {
      if (historyRef.current && !historyRef.current.contains(event.target)) {
        setHistoryOpen(false);
      }
    };
    const handleEscape = (event) => {
      if (event.key === "Escape") setHistoryOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [historyOpen]);

  const currentSession = useMemo(
    () => sessions.find((session) => session.id === activeSessionId) || null,
    [sessions, activeSessionId]
  );
  const currentMessages = currentSession?.messages || [];
  const sessionItems = useMemo(
    () => [...sessions].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
    [sessions]
  );
  const canSend = !isSending && !!selectedModel && (draft.trim().length > 0 || attachments.length > 0);

  // Persist each key independently: one failing write (quota) must not take
  // the draft/model/key selection down with it. Sessions are stored bounded
  // and without attachment data URLs (see stripSessionsForStorage).
  const persist = useCallback((writes) => {
    for (const [key, value] of writes) {
      try {
        globalThis.localStorage.setItem(key, value);
      } catch {
        if (!storageWarnedRef.current) {
          storageWarnedRef.current = true;
          setChatError("Riwayat chat tidak bisa disimpan di browser (storage penuh). Chat tetap bisa dipakai, tapi tidak tersimpan setelah reload.");
        }
      }
    }
  }, []);

  useEffect(() => {
    persist([
      [STORAGE_KEYS.sessions, JSON.stringify(stripSessionsForStorage(sessions))],
      [STORAGE_KEYS.activeSessionId, activeSessionId],
      [STORAGE_KEYS.model, JSON.stringify(selectedModel)],
      [STORAGE_KEYS.apiKeyId, activeApiKeyId],
    ]);
  }, [persist, sessions, activeSessionId, selectedModel, activeApiKeyId]);

  // Draft on its own effect: typing must not re-serialize the whole history.
  useEffect(() => {
    persist([[STORAGE_KEYS.draft, draft.slice(0, BASIC_CHAT_LIMITS.maxMessageChars)]]);
  }, [persist, draft]);

  // Keep the latest message in view while streaming, unless the user has
  // scrolled up to read — then leave their position alone.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [currentMessages.length, streamingText, activeSessionId]);

  // Composer grows with the draft (capped), instead of staying one row.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  const updateSession = useCallback((sessionId, updater) => {
    // Move the touched session to the front so the bounded storage slice
    // can never drop the conversation currently in use.
    setSessions((prev) => {
      const target = prev.find((session) => session.id === sessionId);
      if (!target) return prev;
      return [updater(target), ...prev.filter((session) => session.id !== sessionId)];
    });
  }, []);

  const handleNewChat = () => {
    if (isSending) return;
    // Reuse an already-empty current chat instead of stacking empty sessions.
    if (currentSession && currentSession.messages.length === 0) {
      setHistoryOpen(false);
      textareaRef.current?.focus();
      return;
    }
    const session = newSession(selectedModel);
    setSessions((prev) => [session, ...prev].slice(0, BASIC_CHAT_LIMITS.maxSessions));
    setActiveSessionId(session.id);
    setDraft("");
    setAttachments([]);
    setChatError("");
    setHistoryOpen(false);
    stickToBottomRef.current = true;
  };

  const handleSelectSession = (sessionId) => {
    if (isSending) return;
    const session = sessions.find((item) => item.id === sessionId);
    if (!session) return;
    setActiveSessionId(sessionId);
    if (session.modelId) {
      setSelectedModel({ value: session.modelId, name: session.modelName || session.modelId });
    }
    setHistoryOpen(false);
    stickToBottomRef.current = true;
  };

  const handleDeleteCurrentChat = () => {
    if (isSending || !activeSessionId) return;
    const nextSessions = sessions.filter((session) => session.id !== activeSessionId);
    const fallback = [...nextSessions]
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0] || null;
    if (fallback) {
      setSessions(nextSessions);
      setActiveSessionId(fallback.id);
      if (fallback.modelId) {
        setSelectedModel({ value: fallback.modelId, name: fallback.modelName || fallback.modelId });
      }
    } else {
      // Never dead-end with no session: start a fresh one on the same model.
      const session = newSession(selectedModel);
      setSessions([session]);
      setActiveSessionId(session.id);
    }
    setAttachments([]);
    setConfirmDeleteOpen(false);
    stickToBottomRef.current = true;
  };

  const handleSelectModel = (picked) => {
    const value = typeof picked === "string" ? picked : picked?.value || "";
    if (!value) return;
    if (picked?.isPlaceholder) {
      // Compatible provider with no registered model yet: the placeholder
      // value ("prefix/model-id") is not callable. Say so instead of
      // letting the send fail upstream with a confusing model error.
      setChatError("Provider itu belum punya model terdaftar. Tambahkan model dulu di halaman Providers, lalu pilih lagi di sini.");
      return;
    }
    const model = { value, name: picked?.name || value };
    setSelectedModel(model);
    setChatError("");
    // Switch in place: the conversation (and its context) carries over,
    // each assistant turn keeps the name of the model that produced it.
    if (currentSession) {
      updateSession(currentSession.id, (session) => ({
        ...session,
        providerId: value.includes("/") ? value.split("/")[0] : "",
        modelId: value,
        modelName: model.name,
      }));
    }
  };

  const attachFiles = async (files) => {
    const incoming = Array.from(files || []);
    if (incoming.length === 0) return;
    const problems = [];
    const accepted = [];
    const attachedBytes = attachments.reduce((sum, a) => sum + (a.size || 0), 0);
    let acceptedBytes = 0;
    for (const file of incoming) {
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) {
        problems.push(`${file.name}: hanya gambar PNG/JPG/WebP/GIF yang bisa dilampirkan`);
      } else if (file.size > BASIC_CHAT_LIMITS.maxAttachmentBytes) {
        problems.push(`${file.name}: lebih dari ${Math.round(BASIC_CHAT_LIMITS.maxAttachmentBytes / 1024 / 1024)}MB`);
      } else if (attachments.length + accepted.length >= BASIC_CHAT_LIMITS.maxAttachmentsPerMessage) {
        problems.push(`maksimal ${BASIC_CHAT_LIMITS.maxAttachmentsPerMessage} gambar per pesan`);
        break;
      } else if (attachedBytes + acceptedBytes + file.size > BASIC_CHAT_LIMITS.maxAttachmentTotalBytes) {
        problems.push(`${file.name}: total lampiran maksimal ${Math.round(BASIC_CHAT_LIMITS.maxAttachmentTotalBytes / 1024 / 1024)}MB per pesan`);
      } else {
        accepted.push(file);
        acceptedBytes += file.size;
      }
    }
    const converted = await Promise.allSettled(accepted.map(async (file) => ({
      id: createId(),
      name: file.name,
      type: file.type,
      size: file.size,
      dataUrl: await fileToDataUrl(file),
    })));
    const ready = converted.filter((result) => result.status === "fulfilled").map((result) => result.value);
    if (ready.length < accepted.length) problems.push("sebagian gambar gagal dibaca");
    if (ready.length > 0) setAttachments((prev) => [...prev, ...ready].slice(0, BASIC_CHAT_LIMITS.maxAttachmentsPerMessage));
    if (problems.length > 0) setChatError(problems.join(". ") + ".");
  };

  const handleAttachFiles = async (event) => {
    try {
      await attachFiles(event.target.files);
    } finally {
      event.target.value = "";
    }
  };

  const handlePaste = (event) => {
    const images = Array.from(event.clipboardData?.files || [])
      .filter((file) => file.type.startsWith("image/")); // attachFiles validates the exact types
    if (images.length === 0) return;
    event.preventDefault();
    attachFiles(images);
  };

  const removeAttachment = (attachmentId) => {
    setAttachments((prev) => prev.filter((attachment) => attachment.id !== attachmentId));
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleCopyMessage = async (message) => {
    try {
      await navigator.clipboard.writeText(message.content || "");
      setCopiedMessageId(message.id);
      setTimeout(() => setCopiedMessageId((current) => (current === message.id ? "" : current)), 1500);
    } catch {
      setChatError("Gagal menyalin pesan (clipboard tidak tersedia).");
    }
  };

  const sendMessage = async () => {
    // Synchronous guard: state alone cannot stop an Enter+click double-fire,
    // and a second send would abort the first and then have its Stop
    // button/state cleared by the first send's finally block.
    if (sendingRef.current) return;
    if (!selectedModel) {
      setChatError("Pilih model dulu untuk mengirim.");
      setModelPickerOpen(true);
      return;
    }
    const selectedKey = apiKeys.find((key) => key.id === activeApiKeyId) || null;
    if (!selectedKey) {
      setChatError(keysState === "error"
        ? "API key gagal dimuat. Coba muat ulang daftar key."
        : keysUnusable
          ? "Semua API key nonaktif atau kedaluwarsa. Aktifkan atau buat key baru di Endpoint & Key."
          : "Pilih API key dulu untuk mengirim (buat di Endpoint & Key bila belum ada).");
      return;
    }
    const userText = draft.trim();
    if (!userText && attachments.length === 0) return;

    let session = currentSession;
    if (!session) {
      session = newSession(selectedModel);
      setSessions((prev) => [session, ...prev].slice(0, BASIC_CHAT_LIMITS.maxSessions));
      setActiveSessionId(session.id);
    }
    const sessionId = session.id;

    const userMessage = {
      id: createId(),
      role: "user",
      content: userText,
      attachments: attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        type: attachment.type,
        dataUrl: attachment.dataUrl,
      })),
      status: "done",
      createdAt: new Date().toISOString(),
    };
    const assistantMessageId = createId();
    const assistantMessage = {
      id: assistantMessageId,
      role: "assistant",
      content: "",
      modelName: selectedModel.name,
      status: "streaming",
      createdAt: new Date().toISOString(),
    };
    const nextMessages = [...session.messages, userMessage, assistantMessage]
      .slice(-BASIC_CHAT_LIMITS.maxMessagesPerSession);

    updateSession(sessionId, (current) => ({
      ...current,
      providerId: selectedModel.value.includes("/") ? selectedModel.value.split("/")[0] : "",
      modelId: selectedModel.value,
      modelName: selectedModel.name,
      messages: nextMessages,
      updatedAt: new Date().toISOString(),
      title: current.title === "New chat" ? makeSessionTitle(userText || "Image") : current.title,
    }));
    setDraft("");
    setAttachments([]);
    setChatError("");
    sendingRef.current = true;
    setIsSending(true);
    setStreamingMessageId(assistantMessageId);
    setStreamingText("");
    stickToBottomRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;

    const commitAssistant = (content, status) => {
      updateSession(sessionId, (current) => ({
        ...current,
        messages: current.messages.map((message) => (
          message.id === assistantMessageId ? { ...message, content, status } : message
        )),
        updatedAt: new Date().toISOString(),
      }));
    };

    let assistantText = "";
    let reasoningText = "";
    try {
      const response = await fetch("/api/basic-chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          keyId: selectedKey.id,
          model: selectedModel.value,
          messages: buildRequestMessages(nextMessages),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(extractUpstreamError(detail, response.status));
      }

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("text/event-stream")) {
        // Non-streaming JSON completion (or a JSON error with HTTP 200).
        const data = await response.json().catch(() => ({}));
        const chunk = readStreamChunk(data);
        if (chunk.error) throw new Error(chunk.error);
        assistantText = chunk.text;
        reasoningText = chunk.reasoning;
      } else {
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Streaming tidak tersedia dari server.");
        const decoder = new TextDecoder();
        let buffer = "";
        let streamError = "";
        const consumeLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) return;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") return;
          let chunk;
          try {
            chunk = JSON.parse(payload);
          } catch {
            return; // Partial/keepalive noise; a real error frame is JSON.
          }
          const parsed = readStreamChunk(chunk);
          if (parsed.error) {
            streamError = parsed.error;
            return;
          }
          // Bound accumulation: a runaway stream must not grow state (and
          // then localStorage) without limit.
          if (parsed.text) {
            assistantText = (assistantText + parsed.text).slice(0, BASIC_CHAT_LIMITS.maxMessageChars);
          }
          if (parsed.reasoning) {
            reasoningText = (reasoningText + parsed.reasoning).slice(0, BASIC_CHAT_LIMITS.maxMessageChars);
          }
          if (parsed.text || parsed.reasoning) {
            // Only the streaming bubble re-renders per chunk; the session
            // (and localStorage) is written once, when the turn commits.
            setStreamingText(assistantText || reasoningText);
          }
        };
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || "";
          for (const line of lines) consumeLine(line);
          if (streamError) {
            // Stop the upstream generation instead of draining it into void.
            await reader.cancel().catch(() => {});
            break;
          }
        }
        // Final line may arrive without a trailing newline.
        buffer += decoder.decode();
        if (buffer.trim()) consumeLine(buffer);
        if (streamError) throw new Error(streamError);
      }

      const finalText = assistantText || reasoningText;
      if (!finalText.trim()) {
        commitAssistant("Error: model mengembalikan respons kosong.", "error");
        setChatError("Model mengembalikan respons kosong. Coba lagi atau pilih model lain.");
      } else {
        commitAssistant(finalText, "done");
      }
    } catch (error) {
      if (error?.name === "AbortError") {
        // Keep whatever arrived; mark it stopped instead of leaving the
        // bubble stuck in "streaming" forever (including after reload).
        commitAssistant(assistantText || reasoningText, "stopped");
      } else {
        const errorText = error?.message || "Failed to send message.";
        const partial = assistantText || reasoningText;
        commitAssistant(partial || `Error: ${errorText}`, "error");
        setChatError(errorText);
      }
    } finally {
      sendingRef.current = false;
      setIsSending(false);
      setStreamingMessageId("");
      setStreamingText("");
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const handleKeyDown = (event) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    // IME composition Enter confirms the candidate; it must not send.
    if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
    // On touch keyboards Enter is a newline key (no Shift to fall back on);
    // sending stays on the send button there.
    if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) return;
    event.preventDefault();
    if (canSend) sendMessage();
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const keyPlaceholder = keysState === "loading"
    ? "Memuat API key…"
    : keysState === "error"
      ? "API key gagal dimuat"
      : keysUnusable
        ? "Key nonaktif / kedaluwarsa"
        : "Buat API key dulu di Endpoint & Key";

  const controlClass = "inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-border-subtle bg-surface-2 px-3 text-sm text-text-muted transition hover:border-brand-500/40 hover:text-text-main disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bg text-text-main">
      <div className="relative mx-auto flex h-full min-h-0 w-full max-w-4xl flex-1 flex-col">
        {/* Header slab: model picker trigger + key + history actions */}
        <div className="shrink-0 px-3 pt-3 sm:px-6">
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-surface p-2 shadow-[var(--shadow-soft)]">
            <button
              type="button"
              onClick={() => setModelPickerOpen(true)}
              disabled={isSending}
              aria-haspopup="dialog"
              className="flex h-11 min-w-[170px] flex-1 items-center gap-2 rounded-xl border border-border-subtle bg-surface-2 px-3 text-left transition hover:border-brand-500/40 disabled:cursor-not-allowed disabled:opacity-50 sm:max-w-[340px]"
            >
              <span className="material-symbols-outlined shrink-0 text-[20px] text-primary">smart_toy</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold leading-5 text-text-main">
                  {selectedModel ? selectedModel.name : "Pilih model"}
                </span>
                <span className="block truncate font-mono text-[11px] leading-4 text-text-muted">
                  {selectedModel ? selectedModel.value : "Provider, combo, atau custom model"}
                </span>
              </span>
              <span className="material-symbols-outlined shrink-0 text-[18px] text-text-muted">expand_more</span>
            </button>

            <div className="ml-auto flex items-center gap-2">
              <select
                value={activeApiKeyId}
                onChange={(event) => setActiveApiKeyId(event.target.value)}
                disabled={isSending || apiKeys.length === 0}
                aria-label="API key"
                className="h-11 max-w-[128px] truncate rounded-xl border border-border-subtle bg-surface-2 px-2.5 text-xs text-text-main transition hover:border-brand-500/40 disabled:cursor-not-allowed disabled:opacity-60 sm:max-w-[190px] sm:text-sm"
              >
                {apiKeys.length === 0 ? (
                  <option value="">{keyPlaceholder}</option>
                ) : (
                  apiKeys.map((key) => (
                    <option key={key.id} value={key.id}>
                      {key.name || key.id}{key.last4 ? ` (…${key.last4})` : ""}
                    </option>
                  ))
                )}
              </select>
              {keysState === "error" ? (
                <button type="button" onClick={() => { setKeysState("loading"); setKeysReload((n) => n + 1); }} className={controlClass} aria-label="Muat ulang API key">
                  <span className="material-symbols-outlined text-[18px]">refresh</span>
                  <span className="hidden md:inline">Retry</span>
                </button>
              ) : null}
              <button type="button" onClick={handleNewChat} disabled={isSending} className={controlClass} aria-label="Chat baru">
                <span className="material-symbols-outlined text-[18px]">add</span>
                <span className="hidden md:inline">New</span>
              </button>
              <div ref={historyRef} className="relative">
                <button
                  type="button"
                  onClick={() => setHistoryOpen((value) => !value)}
                  aria-expanded={historyOpen}
                  aria-haspopup="true"
                  className={controlClass}
                >
                  <span className="material-symbols-outlined text-[18px]">history</span>
                  <span className="hidden md:inline">History</span>
                </button>
                {historyOpen ? (
                  <div className="absolute right-0 top-[calc(100%+8px)] z-30 w-[min(360px,calc(100vw-2rem))] rounded-2xl border border-border bg-surface p-2 shadow-[var(--shadow-elev)]">
                    <p className="px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-text-subtle">
                      Recent chats
                    </p>
                    <div className="custom-scrollbar max-h-[48vh] space-y-1 overflow-y-auto">
                      {sessionItems.length === 0 ? (
                        <p className="rounded-xl border border-dashed border-border px-3 py-4 text-sm text-text-muted">
                          No conversations yet.
                        </p>
                      ) : sessionItems.map((session) => {
                        const isActive = session.id === activeSessionId;
                        const latestUser = [...session.messages].reverse()
                          .find((message) => message.role === "user");
                        return (
                          <button
                            key={session.id}
                            type="button"
                            onClick={() => handleSelectSession(session.id)}
                            disabled={isSending}
                            className={`w-full rounded-xl border px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${isActive ? "border-brand-500/40 bg-primary/10" : "border-transparent hover:bg-surface-2"}`}
                          >
                            <span className="flex items-start justify-between gap-3">
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium text-text-main">{session.title}</span>
                                <span className="mt-0.5 block truncate text-xs text-text-muted">
                                  {latestUser?.content || session.modelName || "Empty chat"}
                                </span>
                              </span>
                              <span className="shrink-0 text-[10px] text-text-subtle">
                                {formatRelativeTime(session.updatedAt)}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(true)}
                disabled={isSending || !activeSessionId || sessions.length === 0}
                className={controlClass}
                aria-label="Hapus chat ini"
              >
                <span className="material-symbols-outlined text-[18px]">delete</span>
                <span className="hidden md:inline">Clear</span>
              </button>
            </div>
          </div>
        </div>

        {chatError ? (
          <div role="alert" className="mx-3 mt-3 flex shrink-0 items-start gap-2.5 rounded-xl border border-danger/25 bg-danger/10 px-3.5 py-2.5 text-danger sm:mx-6">
            <span className="material-symbols-outlined mt-0.5 shrink-0 text-[18px]">error</span>
            <p className="min-w-0 flex-1 text-sm leading-6">{chatError}</p>
            <button
              type="button"
              onClick={() => setChatError("")}
              aria-label="Tutup pesan error"
              className="shrink-0 rounded-full p-0.5 transition hover:bg-danger/10"
            >
              <span className="material-symbols-outlined text-[16px]">close</span>
            </button>
          </div>
        ) : null}

        {/* Messages */}
        <div ref={scrollRef} onScroll={handleScroll} className="custom-scrollbar min-h-0 flex-1 overflow-y-auto">
          {currentMessages.length === 0 ? (
            <div className="px-3 py-10 sm:px-6">
              <div className="mx-auto max-w-xl rounded-[20px] border border-border bg-surface p-6 text-center shadow-[var(--shadow-soft)] sm:p-8">
                <div className="mx-auto flex size-14 items-center justify-center rounded-2xl border border-border-subtle bg-surface-2 text-primary">
                  <span className="material-symbols-outlined text-[28px]">forum</span>
                </div>
                <h2 className="mt-4 text-xl font-semibold text-text-main">Start a conversation</h2>
                <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-text-muted">
                  Chat langsung dengan model dari provider yang terhubung, combo, atau custom model —
                  picker yang sama dengan Add Model to Combo.
                </p>
                {selectedModel ? (
                  <p className="mt-3 truncate font-mono text-xs text-text-subtle">{selectedModel.value}</p>
                ) : (
                  <div className="mt-5">
                    <Button icon="smart_toy" onClick={() => setModelPickerOpen(true)}>
                      Pilih model
                    </Button>
                  </div>
                )}
                {keysState === "ready" && apiKeys.length === 0 ? (
                  <p className="mt-4 text-sm leading-6 text-text-muted">
                    {keysUnusable
                      ? "Semua API key nonaktif atau kedaluwarsa — "
                      : "Belum ada API key — "}
                    <a href="/dashboard/endpoint" className="font-semibold text-primary underline">
                      atur di Endpoint &amp; Key
                    </a>
                    , lalu kirim pesan pertama kamu.
                  </p>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-3 py-5 sm:px-4">
              {currentMessages.map((message) => {
                const isUser = message.role === "user";
                const isStreaming = !isUser && message.id === streamingMessageId;
                const content = isStreaming ? streamingText : message.content;
                return (
                  <div key={message.id} className={`flex w-full ${isUser ? "justify-end" : "justify-start"}`}>
                    <div className={isUser
                      ? "max-w-[88%] rounded-[20px] rounded-br-md border border-primary/15 bg-primary/10 px-4 py-3 sm:max-w-[75%]"
                      : "w-full max-w-full"}
                    >
                      <div className="mb-1.5 flex items-center gap-2">
                        {!isUser ? (
                          <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-surface-2 text-primary">
                            <span className="material-symbols-outlined text-[16px]">smart_toy</span>
                          </span>
                        ) : null}
                        <span className="truncate text-xs font-semibold text-text-main">
                          {isUser ? "You" : message.modelName || currentSession?.modelName || "Assistant"}
                        </span>
                        {message.status === "stopped" ? (
                          <span className="text-[11px] italic text-text-subtle">dihentikan</span>
                        ) : null}
                        {content ? (
                          <button
                            type="button"
                            onClick={() => handleCopyMessage({ ...message, content })}
                            aria-label="Salin pesan"
                            className="ml-auto shrink-0 rounded-full p-1 text-text-subtle transition hover:bg-surface-2 hover:text-text-main"
                          >
                            <span className="material-symbols-outlined text-[15px]">
                              {copiedMessageId === message.id ? "check" : "content_copy"}
                            </span>
                          </button>
                        ) : null}
                      </div>

                      {message.attachments?.length ? (
                        <div className="mb-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {message.attachments.map((attachment) => (
                            attachment.dataUrl ? (
                              <a
                                key={attachment.id}
                                href={attachment.dataUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="overflow-hidden rounded-xl border border-border-subtle bg-surface-2"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element -- user attachment data URL */}
                                <img
                                  src={attachment.dataUrl}
                                  alt={attachment.name}
                                  className="h-28 w-full object-cover"
                                  loading="lazy"
                                  decoding="async"
                                />
                              </a>
                            ) : (
                              <span
                                key={attachment.id}
                                className="flex items-center gap-1.5 rounded-xl border border-border-subtle bg-surface-2 px-2.5 py-2 text-xs text-text-muted"
                              >
                                <span className="material-symbols-outlined shrink-0 text-[16px]">image</span>
                                <span className="truncate">{attachment.name}</span>
                              </span>
                            )
                          ))}
                        </div>
                      ) : null}

                      <div className={`whitespace-pre-wrap break-words text-[15px] leading-7 ${message.status === "error" ? "text-danger" : "text-text-main"}`}>
                        {content}
                        {isStreaming && !content ? (
                          <span className="inline-block animate-pulse text-primary">▋</span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Composer */}
        <div className="shrink-0 px-3 pb-2 pt-1 sm:px-4">
          {attachments.length > 0 ? (
            <div className="mx-auto mb-2 flex w-full max-w-3xl flex-wrap gap-2">
              {attachments.map((attachment) => (
                <span
                  key={attachment.id}
                  className="flex items-center gap-2 rounded-full border border-border bg-surface py-1 pl-1.5 pr-2 shadow-[var(--shadow-soft)]"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- user attachment data URL */}
                  <img src={attachment.dataUrl} alt="" className="size-7 rounded-full object-cover" />
                  <span className="max-w-[10rem] truncate text-xs text-text-main">{attachment.name}</span>
                  <button
                    type="button"
                    onClick={() => removeAttachment(attachment.id)}
                    aria-label={`Hapus lampiran ${attachment.name}`}
                    className="rounded-full p-0.5 text-text-muted transition hover:bg-surface-2 hover:text-text-main"
                  >
                    <span className="material-symbols-outlined text-[15px]">close</span>
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <div className="mx-auto w-full max-w-3xl rounded-[24px] border border-border bg-surface px-2.5 pb-2 pt-2.5 shadow-[var(--shadow-soft)] transition focus-within:border-brand-500/40">
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value.slice(0, BASIC_CHAT_LIMITS.maxMessageChars))}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={selectedModel ? "Message AI" : "Pilih model dulu, lalu tulis pesan…"}
              rows={1}
              aria-label="Pesan"
              className="custom-scrollbar max-h-40 w-full resize-none overflow-y-auto bg-transparent px-2 text-[15px] leading-6 text-text-main outline-none placeholder:text-text-subtle"
            />
            <div className="mt-1.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={!selectedModel || isSending}
                aria-label="Lampirkan gambar"
                className="flex size-9 shrink-0 items-center justify-center rounded-full text-text-muted transition hover:bg-surface-2 hover:text-text-main disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[20px]">attach_file</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={handleAttachFiles}
              />
              <span className="min-w-0 truncate text-xs text-text-subtle">
                {selectedModel ? selectedModel.name : "No model"}
              </span>
              <span className="flex-1" />
              <span className="hidden shrink-0 text-[11px] text-text-subtle lg:block">
                Enter kirim · Shift+Enter baris baru
              </span>
              {isSending ? (
                <button
                  type="button"
                  onClick={handleStop}
                  aria-label="Hentikan respons"
                  className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-3 text-text-main transition hover:bg-surface-2"
                >
                  <span className="material-symbols-outlined text-[16px]">stop</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={sendMessage}
                disabled={!canSend}
                aria-label="Kirim pesan"
                className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-white transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-text-subtle"
              >
                <span className="material-symbols-outlined text-[16px]">arrow_upward</span>
              </button>
            </div>
          </div>
          <p className="mx-auto max-w-3xl px-2 pb-1 pt-2 text-center text-[11px] leading-4 text-text-subtle">
            Riwayat tersimpan lokal di browser (maks {BASIC_CHAT_LIMITS.maxSessions} chat) ·
            gambar tidak disimpan setelah reload
          </p>
        </div>
      </div>

      {/* Same picker as "Add Model to Combo" — one catalog, one search,
          one set of model values. Single-select, like the judge picker. */}
      {modelPickerOpen ? (
        <ModelSelectModal
          isOpen={modelPickerOpen}
          onClose={() => setModelPickerOpen(false)}
          onSelect={handleSelectModel}
          modelAliases={modelAliases}
          title="Select Model"
          selectedModel={selectedModel?.value || null}
          addedModelValues={selectedModel ? [selectedModel.value] : []}
          closeOnSelect={true}
        />
      ) : null}

      <ConfirmModal
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={handleDeleteCurrentChat}
        title="Hapus chat ini?"
        message="Seluruh isi chat ini akan dihapus dari riwayat lokal. Tindakan ini tidak bisa dibatalkan."
        confirmText="Hapus"
        cancelText="Batal"
        variant="danger"
      />
    </div>
  );
}
