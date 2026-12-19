// Combo advisor ranking (R1/R4) — pure functions, no I/O, no mutation.
//
// Candidates are plain objects shaped like:
//   { id: "provider/model", provider, free, healthy, rateLimited,
//     latencyMs, contextWindow, tools, reasoning }
// Callers filter the catalog with isChatModelId first; the builders below
// dedupe by model so the same model never appears twice in one draft.

// Non-chat modalities, matched as whole tokens of the model part so chat
// ids that merely contain the letters (e.g. "mimo-v2.6-flash-free") pass.
const NON_CHAT_TOKENS = new Set([
  "image", "img", "flux", "dalle", "imagen", "sdxl",
  "tts", "stt", "speech", "audio", "whisper", "transcribe", "transcription",
  "embed", "embedding", "embeddings",
  "rerank", "reranker", "moderation", "video", "music",
]);

export function isChatModelId(id) {
  if (typeof id !== "string") return false;
  const slash = id.indexOf("/");
  if (slash <= 0 || slash === id.length - 1) return false;
  const model = id.slice(slash + 1).toLowerCase();
  const tokens = model.split(/[^a-z0-9]+/).filter(Boolean);
  return !tokens.some((t) => NON_CHAT_TOKENS.has(t));
}

function modelKey(id) {
  const slash = id.indexOf("/");
  return (slash >= 0 ? id.slice(slash + 1) : id).toLowerCase();
}

function latency(c) {
  return Number.isFinite(c.latencyMs) ? c.latencyMs : Infinity;
}

function context(c) {
  return Number.isFinite(c.contextWindow) ? c.contextWindow : 0;
}

// Usable right now: healthy and not rate-limited. Used as the first sort
// key everywhere so a dead account never outranks a live one.
function usableRank(c) {
  return c.healthy && !c.rateLimited ? 0 : 1;
}

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// One entry per model (the part after "provider/"): the healthy,
// non-rate-limited, lower-latency account wins. First-seen model order
// is preserved; the input array and its objects are not mutated.
export function dedupeCandidates(candidates) {
  const best = new Map();
  for (const c of candidates || []) {
    if (!c || typeof c.id !== "string" || !c.id) continue;
    const key = modelKey(c.id);
    const cur = best.get(key);
    if (!cur) {
      best.set(key, c);
      continue;
    }
    const better =
      usableRank(c) < usableRank(cur) ||
      (usableRank(c) === usableRank(cur) &&
        (Boolean(c.healthy) !== Boolean(cur.healthy)
          ? c.healthy
          : latency(c) < latency(cur)));
    if (better) best.set(key, c);
  }
  return [...best.values()];
}

// Free stack: free + healthy + not rate-limited models become members
// (fastest first); free but rate-limited models park in holding until
// their limit resets. Paid models and unhealthy free models are left out.
export function buildFreeStack(candidates) {
  const pool = dedupeCandidates(candidates).filter((c) => c.free);
  const bySpeed = (a, b) => latency(a) - latency(b) || context(b) - context(a) || byId(a, b);
  const members = pool
    .filter((c) => c.healthy && !c.rateLimited)
    .sort(bySpeed)
    .map((c) => c.id);
  const holding = pool
    .filter((c) => c.rateLimited)
    .sort(bySpeed)
    .map((c) => c.id);
  return { members, holding };
}

// Tiered draft: one model per tier, never repeating a model.
//   quality — tools + reasoning first, then largest context window
//   cheap   — a free model (fastest free one); null when none is free
//   fast    — lowest latency among what is left
// Cheap is picked before fast so the fast tier cannot steal the only
// free model and leave cheap empty. Usable (healthy, not rate-limited)
// candidates outrank unusable ones inside every tier, but an unusable
// candidate still fills a tier when nothing usable remains.
export function buildTieredDraft(candidates) {
  const pool = dedupeCandidates(candidates);
  const taken = new Set();
  const pick = (eligible, compare) => {
    const choice = pool
      .filter((c) => !taken.has(modelKey(c.id)) && eligible(c))
      .sort((a, b) => usableRank(a) - usableRank(b) || compare(a, b) || byId(a, b))[0];
    if (choice) taken.add(modelKey(choice.id));
    return choice ? choice.id : null;
  };

  const quality = pick(
    () => true,
    (a, b) =>
      Number(Boolean(b.tools)) + Number(Boolean(b.reasoning)) -
        (Number(Boolean(a.tools)) + Number(Boolean(a.reasoning))) ||
      context(b) - context(a) ||
      latency(a) - latency(b),
  );
  const cheap = pick(
    (c) => c.free,
    (a, b) => latency(a) - latency(b) || context(b) - context(a),
  );
  const fast = pick(
    () => true,
    (a, b) => latency(a) - latency(b) || context(b) - context(a),
  );

  return {
    members: [quality, fast, cheap].filter(Boolean),
    tiers: { quality, fast, cheap },
    holding: [],
  };
}

// Dry-run: would applying this draft create a new combo, or does one
// with the proposed name already exist? Name comparison is trimmed and
// case-insensitive; existingCombos entries may be { name } or strings.
// Nothing is mutated — members/holding are copies.
export function dryRunPreview({ draft, existingCombos, proposedName } = {}) {
  const name = typeof proposedName === "string" ? proposedName.trim() : "";
  const members = Array.isArray(draft?.members) ? [...draft.members] : [];
  const holding = Array.isArray(draft?.holding) ? [...draft.holding] : [];
  const exists = (existingCombos || []).some((combo) => {
    const existing = typeof combo === "string" ? combo : combo?.name;
    return typeof existing === "string" && name !== "" &&
      existing.trim().toLowerCase() === name.toLowerCase();
  });
  const wouldCreate = name !== "" && members.length > 0 && !exists;
  return {
    wouldCreate,
    exists,
    name,
    members,
    holding,
    reason: exists
      ? "already-exists"
      : name === ""
        ? "missing-name"
        : members.length === 0
          ? "empty-draft"
          : "would-create",
  };
}
