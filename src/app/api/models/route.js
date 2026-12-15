import { NextResponse } from "next/server";
import { getModelAliases, setModelAlias, getCustomModels } from "@/models";
import { getComboByName, getInjectVariants } from "@/lib/localDb";
import { cleanModelAliasInput, modelAliasConflict } from "@/lib/modelAliasValidation";
import { getModelsCatalogCache, setModelsCatalogCache, invalidateModelsCatalogCache } from "@/lib/modelsCatalogCache";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { AI_MODELS } from "@/shared/constants/models";
import { getProviderAlias, ALIAS_TO_ID } from "@/shared/constants/providers";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { sanitizeModelCapsOverride } from "@/shared/constants/models";

// 9Router Pro: the catalog is near-static (constants + aliases + disabled +
// custom rows) but ~320KB to build and ship — cache the payload for 30s so
// dashboard loads after the first are instant. Alias/disabled/custom edits
// show up within the TTL.
const MODELS_CACHE_TTL_MS = 30000;

// Test hook (precedent: __resetKeyRateLimiter): drop the cached catalog so a
// test can re-drive GET with different aliases/disabled/custom rows. Alias
// writes invalidate through the same lib slot, immediately, not via TTL.
export function __resetModelsCache() {
  invalidateModelsCatalogCache();
}

// Canonical alias storage is { alias: "provider/model" }, so the per-model
// `alias` field needs a reverse lookup by target. The UI stores targets in
// routed form (`ocg/model`), the catalog also lists full form
// (`opencode-go/model`) — index by the stored target and check both.
// Several aliases may point at one model; prefer the bare model-id alias
// (the "Add Model" pattern) so the field is deterministic.
function aliasByTarget(modelAliases) {
  const map = new Map();
  for (const [alias, target] of Object.entries(modelAliases || {})) {
    const full = typeof target === "string"
      ? target
      : target && typeof target === "object" && target.provider && target.model
        ? `${target.provider}/${target.model}`
        : null;
    if (!full || !full.includes("/")) continue;
    const bareId = full.slice(full.indexOf("/") + 1);
    if (!map.has(full) || alias === bareId) map.set(full, alias);
  }
  return map;
}

// GET /api/models - Get models with aliases
export async function GET() {
  try {
    const cached = getModelsCatalogCache(MODELS_CACHE_TTL_MS);
    if (cached) {
      return NextResponse.json(cached);
    }
    const modelAliases = await getModelAliases();
    const aliasFor = aliasByTarget(modelAliases);
    const disabled = await getDisabledModels();

    const models = AI_MODELS
      .filter((m) => {
        const alias = getProviderAlias(m.provider) || m.provider;
        const list = disabled[alias] || disabled[m.provider] || [];
        return !list.includes(m.model);
      })
      .map((m) => {
        const fullModel = `${m.provider}/${m.model}`;
        const providerAlias = getProviderAlias(m.provider) || m.provider;
        const routedModel = `${providerAlias}/${m.model}`;
        const c = getCapabilitiesForModel(m.provider, m.model);
        const thinkingLevels = getThinkingLevels(m.provider, m.model);
        return {
          ...m,
          fullModel,
          routedModel,
          alias: aliasFor.get(fullModel) || aliasFor.get(routedModel) || m.model,
          // Same per-model set /v1/models already publishes, so CLI-tool cards can
          // seed thinking levels instead of guessing them (Pi, opencode).
          ...(Array.isArray(thinkingLevels) && thinkingLevels.length > 0 ? { thinking_levels: thinkingLevels } : {}),
          caps: {
            vision: c.vision,
            search: c.search,
            reasoning: c.reasoning,
            contextWindow: c.contextWindow,
            maxOutput: c.maxOutput,
          },
        };
      });

    // Custom models ride along; their stored caps override the name heuristic.
    // A custom row whose provider alias routes to an already-listed model is a
    // pure shadow: the real entry wins (and is listed first), but this row would
    // land later with the same routedModel key and the client's last-write-wins
    // map then serves its thinner caps (a pre-registry "add custom model" row
    // stores {vision, reasoning} only — no contextWindow). Drop the shadow and
    // resolve the survivors' provider id, not the UI alias: the capability
    // tables are keyed by provider id, and an alias like `ocg` misses the
    // provider-scoped entries and falls back to the generic patterns.
    //
    // Exception: a shadow row carrying an editor override (`capsOverride`,
    // sparse — only the fields the user set) is NOT dropped. Its override
    // merges onto the listed entry instead, so editing a detected model
    // publishes the edited numbers (contextWindow/maxOutput included) to
    // clients that read /api/models. Legacy rows have no capsOverride, so
    // their drop behavior is unchanged.
    const customRows = (await getCustomModels()).filter((m) => m?.id && (m.kind || m.type || "llm") === "llm");
    const byRouted = new Map(models.map((m) => [m.routedModel, m]));
    const byFull = new Map(models.map((m) => [m.fullModel, m]));
    const customModels = [];
    for (const m of customRows) {
      const key = `${m.providerAlias}/${m.id}`;
      const target = byRouted.get(key) || byFull.get(key);
      if (target) {
        const override = sanitizeModelCapsOverride(m.capsOverride);
        if (override && Object.keys(override).length > 0) {
          target.caps = { ...target.caps, ...override };
        }
        continue;
      }
      customModels.push(m);
    }
    for (const m of customModels) {
      const fullModel = `${m.providerAlias}/${m.id}`;
      const providerId = ALIAS_TO_ID[m.providerAlias] || m.providerAlias;
      const c = getCapabilitiesForModel(providerId, m.id);
      const thinkingLevels = getThinkingLevels(providerId, m.id);
      models.push({
        provider: m.providerAlias,
        model: m.id,
        name: m.name || m.id,
        fullModel,
        routedModel: fullModel,
        alias: aliasFor.get(fullModel) || m.id,
        ...(Array.isArray(thinkingLevels) && thinkingLevels.length > 0 ? { thinking_levels: thinkingLevels } : {}),
        caps: {
          vision: c.vision,
          search: c.search,
          reasoning: c.reasoning,
          contextWindow: c.contextWindow,
          maxOutput: c.maxOutput,
          ...(m.caps || {}),
          ...(sanitizeModelCapsOverride(m.capsOverride) || {}),
        },
      });
    }

    return NextResponse.json(setModelsCatalogCache({ models }));
  } catch (error) {
    console.log("Error fetching models:", error);
    return NextResponse.json({ error: "Failed to fetch models" }, { status: 500 });
  }
}

// PUT /api/models - Update model alias (same contract as
// PUT /api/models/alias: storage is { alias: "provider/model" })
export async function PUT(request) {
  try {
    const body = await request.json().catch(() => null);
    const clean = cleanModelAliasInput(body);
    if (clean.error) {
      return NextResponse.json({ error: clean.error }, { status: 400 });
    }
    const { alias, model } = clean;

    const [aliases, combo, variants] = await Promise.all([
      getModelAliases(),
      getComboByName(alias).catch(() => null),
      getInjectVariants().catch(() => ({})),
    ]);
    const conflict = modelAliasConflict({ alias, model, aliases, combo, variants });
    if (conflict) {
      return NextResponse.json({ error: conflict.error }, { status: conflict.status });
    }

    await setModelAlias(alias, model);
    invalidateModelsCatalogCache();

    return NextResponse.json({ success: true, model, alias });
  } catch (error) {
    console.log("Error updating alias:", error);
    return NextResponse.json({ error: "Failed to update alias" }, { status: 500 });
  }
}
