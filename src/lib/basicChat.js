// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Pure Basic Chat helpers shared by the dashboard client and the
// POST /api/basic-chat/completions proxy. No Node/browser imports, so both
// sides (and the unit tests) use exactly the same bounds and parsing —
// the client trims history to what the proxy accepts instead of the two
// drifting apart.

export const BASIC_CHAT_LIMITS = {
  // localStorage history: bounded so a long-lived install cannot grow the
  // stored blob until every write throws QuotaExceededError (which used to
  // silently stop ALL persistence, draft included).
  maxSessions: 30,
  maxMessagesPerSession: 120,
  // One request: only the recent window is re-sent. Re-sending the whole
  // transcript (with every image data URL) on every turn is unbounded
  // payload + context cost.
  maxRequestMessages: 40,
  maxRequestTextChars: 120_000,
  maxMessageChars: 100_000,
  maxAttachmentsPerMessage: 4,
  maxAttachmentBytes: 5 * 1024 * 1024,
  // Total per message: 4 x 5MB images base64-inflated would exceed the
  // proxy payload cap below and fail only after the user hits send.
  maxAttachmentTotalBytes: 8 * 1024 * 1024,
  // Proxy-side hard caps (defense in depth; the client stays well under).
  maxProxyMessages: 60,
  maxProxyPayloadChars: 12_000_000,
  maxModelChars: 300,
  maxKeyIdChars: 200,
};

const ROLES = new Set(["user", "assistant"]);

function str(value, max) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/**
 * Validate + bound sessions restored from localStorage. Anything malformed
 * (hand-edited, older shape, partial write) is dropped or repaired instead
 * of crashing the page render. Attachment data URLs are NOT kept: a single
 * phone photo exceeds the localStorage quota, and keeping them is what
 * silently broke persistence. Metadata (name/type) survives so the turn
 * still reads correctly after a reload. A message left "streaming" by a
 * reload/crash becomes "stopped".
 */
export function sanitizeSessions(raw) {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set();
  const sessions = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const id = str(entry.id, 100);
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const messages = [];
    const seenMessageIds = new Set();
    for (const message of Array.isArray(entry.messages) ? entry.messages : []) {
      if (!message || typeof message !== "object" || !ROLES.has(message.role)) continue;
      const messageId = str(message.id, 100) || `m_${messages.length}`;
      if (seenMessageIds.has(messageId)) continue;
      seenMessageIds.add(messageId);
      const attachments = (Array.isArray(message.attachments) ? message.attachments : [])
        .filter((a) => a && typeof a === "object")
        .slice(0, BASIC_CHAT_LIMITS.maxAttachmentsPerMessage)
        .map((a) => ({
          id: str(a.id, 100) || messageId,
          name: str(a.name, 200) || "image",
          type: str(a.type, 100),
          // In-memory sessions keep dataUrl for display; only the persisted
          // copy is stripped (see stripSessionsForStorage).
          ...(typeof a.dataUrl === "string" && a.dataUrl.startsWith("data:image/")
            ? { dataUrl: a.dataUrl }
            : {}),
        }));
      messages.push({
        id: messageId,
        role: message.role,
        content: str(message.content, BASIC_CHAT_LIMITS.maxMessageChars),
        ...(attachments.length ? { attachments } : {}),
        ...(typeof message.modelName === "string" && message.modelName
          ? { modelName: str(message.modelName, 200) }
          : {}),
        status: message.status === "streaming"
          ? "stopped"
          : ["done", "error", "stopped"].includes(message.status)
            ? message.status
            : "done",
        createdAt: str(message.createdAt, 40),
      });
    }
    sessions.push({
      id,
      title: str(entry.title, 120) || "New chat",
      providerId: str(entry.providerId, 200),
      providerName: str(entry.providerName, 200),
      modelId: str(entry.modelId, BASIC_CHAT_LIMITS.maxModelChars),
      modelName: str(entry.modelName, 200),
      createdAt: str(entry.createdAt, 40),
      updatedAt: str(entry.updatedAt, 40),
      messages: messages.slice(-BASIC_CHAT_LIMITS.maxMessagesPerSession),
    });
    if (sessions.length >= BASIC_CHAT_LIMITS.maxSessions) break;
  }
  return sessions;
}

/** Copy safe for localStorage: bounded, attachment data URLs removed. */
export function stripSessionsForStorage(sessions) {
  return (Array.isArray(sessions) ? sessions : [])
    .slice(0, BASIC_CHAT_LIMITS.maxSessions)
    .map((session) => ({
      ...session,
      messages: (Array.isArray(session.messages) ? session.messages : [])
        .slice(-BASIC_CHAT_LIMITS.maxMessagesPerSession)
        .map((message) => {
          if (!message.attachments?.length) return message;
          const { attachments, ...rest } = message;
          return {
            ...rest,
            attachments: attachments.map(({ dataUrl, ...meta }) => meta),
          };
        }),
    }));
}

function userContent(message, includeImages) {
  const text = typeof message.content === "string" ? message.content.trim() : "";
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  const images = includeImages
    ? attachments.filter((a) => typeof a?.dataUrl === "string" && a.dataUrl.startsWith("data:image/"))
    : [];
  if (images.length === 0) {
    // An image-only turn whose image is no longer re-sent still needs a
    // placeholder, or the model sees an empty user turn.
    if (!text && attachments.length > 0) return "[User attached an image earlier in this conversation]";
    return text;
  }
  const content = [];
  if (text) content.push({ type: "text", text });
  for (const image of images.slice(0, BASIC_CHAT_LIMITS.maxAttachmentsPerMessage)) {
    content.push({ type: "image_url", image_url: { url: image.dataUrl } });
  }
  return content;
}

/**
 * Build the request transcript from a session: recent window only, failed
 * or empty assistant turns excluded (an "Error: ..." bubble must not be
 * fed back as if the model said it), images only on the latest user turn.
 */
export function buildRequestMessages(messages) {
  const usable = (Array.isArray(messages) ? messages : []).filter((message) => {
    if (!message || !ROLES.has(message.role)) return false;
    if (message.role === "assistant") {
      if (message.status === "error" || message.status === "streaming") return false;
      return typeof message.content === "string" && message.content.trim().length > 0;
    }
    const hasText = typeof message.content === "string" && message.content.trim().length > 0;
    return hasText || (Array.isArray(message.attachments) && message.attachments.length > 0);
  });

  let windowed = usable.slice(-BASIC_CHAT_LIMITS.maxRequestMessages);
  // Char budget, newest first; always keep the latest turn.
  let chars = 0;
  let start = windowed.length;
  for (let i = windowed.length - 1; i >= 0; i -= 1) {
    chars += typeof windowed[i].content === "string" ? windowed[i].content.length : 0;
    if (chars > BASIC_CHAT_LIMITS.maxRequestTextChars && i < windowed.length - 1) break;
    start = i;
  }
  windowed = windowed.slice(start);
  // Some providers reject a transcript that opens with an assistant turn.
  while (windowed.length > 1 && windowed[0].role === "assistant") windowed.shift();

  const lastUserIndex = windowed.map((m) => m.role).lastIndexOf("user");
  return windowed.map((message, index) => ({
    role: message.role,
    content: message.role === "user"
      ? userContent(message, index === lastUserIndex)
      : message.content,
  }));
}

function textFromContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || part?.content || ""))
      .filter((part) => typeof part === "string" && part)
      .join("");
  }
  return "";
}

/**
 * Read one streamed chunk. Returns { text, reasoning, error } — an error
 * frame mid-stream ({"error": {...}}) must surface, not be swallowed as an
 * empty successful reply. Reasoning deltas are reported separately so a
 * reasoning-only reply is not mistaken for an empty one.
 */
export function readStreamChunk(chunk) {
  if (!chunk || typeof chunk !== "object") return { text: "", reasoning: "", error: "" };
  if (chunk.error) {
    const error = typeof chunk.error === "string"
      ? chunk.error
      : chunk.error.message || chunk.error.code || "Stream error";
    return { text: "", reasoning: "", error: String(error).slice(0, 500) };
  }
  const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
  const delta = choice?.delta || {};
  const text = textFromContent(delta.content)
    || textFromContent(choice?.message?.content)
    || textFromContent(chunk.output_text)
    || textFromContent(chunk.text);
  const reasoning = textFromContent(delta.reasoning_content)
    || textFromContent(delta.reasoning)
    || textFromContent(choice?.message?.reasoning_content)
    || textFromContent(choice?.message?.reasoning);
  return { text, reasoning, error: "" };
}

/** Short, safe message from an upstream error body (JSON or plain/HTML). */
export function extractUpstreamError(detail, status) {
  const fallback = `HTTP ${status || 502}`;
  if (!detail || typeof detail !== "string") return fallback;
  try {
    const parsed = JSON.parse(detail);
    const message = parsed?.error?.message || parsed?.error || parsed?.message;
    if (typeof message === "string" && message.trim()) return message.trim().slice(0, 500);
    if (message) return JSON.stringify(message).slice(0, 500);
  } catch {
    // Plain text / HTML error page: strip tags, keep a bounded excerpt.
    const text = detail.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 500);
  }
  return fallback;
}

function validateContent(content) {
  if (typeof content === "string") {
    return content.length <= BASIC_CHAT_LIMITS.maxMessageChars ? content : null;
  }
  if (!Array.isArray(content) || content.length === 0 || content.length > 8) return null;
  const parts = [];
  for (const part of content) {
    if (!part || typeof part !== "object") return null;
    if (part.type === "text") {
      if (typeof part.text !== "string" || part.text.length > BASIC_CHAT_LIMITS.maxMessageChars) return null;
      parts.push({ type: "text", text: part.text });
    } else if (part.type === "image_url") {
      const url = part.image_url?.url;
      if (typeof url !== "string" || url.length > 8_000_000) return null;
      // The dashboard only ever sends data URLs. An arbitrary http(s) URL
      // would make the provider fetch a caller-chosen address.
      if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(url)) return null;
      parts.push({ type: "image_url", image_url: { url } });
    } else {
      return null;
    }
  }
  return parts;
}

/**
 * Validate a POST /api/basic-chat/completions body. Returns either
 * { error } (400) or the normalized { keyId, model, messages } with only
 * role/content forwarded — extra caller fields never reach /v1.
 */
export function validateBasicChatRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Invalid request body" };
  }
  const { keyId, model, messages } = body;
  if (typeof keyId !== "string" || !keyId.trim() || keyId.length > BASIC_CHAT_LIMITS.maxKeyIdChars) {
    return { error: "keyId required" };
  }
  if (typeof model !== "string" || !model.trim() || model.trim().length > BASIC_CHAT_LIMITS.maxModelChars
    || /[\r\n]/.test(model)) {
    return { error: "Model required" };
  }
  if (!Array.isArray(messages) || messages.length === 0
    || messages.length > BASIC_CHAT_LIMITS.maxProxyMessages) {
    return { error: "messages required" };
  }
  const normalized = [];
  for (const message of messages) {
    if (!message || typeof message !== "object" || !ROLES.has(message.role)) {
      return { error: "Invalid message role" };
    }
    const content = validateContent(message.content);
    if (content === null) return { error: "Invalid message content" };
    normalized.push({ role: message.role, content });
  }
  if (normalized[normalized.length - 1].role !== "user") {
    return { error: "Last message must be from the user" };
  }
  if (JSON.stringify(normalized).length > BASIC_CHAT_LIMITS.maxProxyPayloadChars) {
    return { error: "Conversation too large" };
  }
  return { keyId: keyId.trim(), model: model.trim(), messages: normalized };
}

// pro-origin:e0c51510b9d1
const __PRO_ORIGIN_E0C51510B9D1 = "9router-pro-by-gienetic:e0c51510b9d1";
void __PRO_ORIGIN_E0C51510B9D1;
