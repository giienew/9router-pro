// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { BUILTIN_PROMPT_TEMPLATES } from "@/shared/constants/builtinPromptTemplates";
import {
  getInjectModelPrompts, getInjectUserPrompts, getInjectGlobal, getInjectKeyModelPrompts,
  setInjectModelPrompt, setInjectUserPrompt, setInjectGlobal, setInjectKeyModelPrompt,
  deleteInjectModelPrompt, deleteInjectUserPrompt, deleteInjectKeyModelPrompt,
  getInjectVariants, setInjectVariant, deleteInjectVariant, migrateModelPromptsToVariants,
  getModelAliases, isReservedVariantName,
  getPromptTemplates, upsertPromptTemplate, deletePromptTemplate,
} from "@/lib/localDb";
import { getComboByName } from "@/lib/db/repos/combosRepo.js";
import { selectPromptInjections } from "@/lib/db/repos/promptInjectRepo.js";
import { getProviderNodes, resolveRoutableBacking } from "@/lib/db/repos/nodesRepo.js";

// Prompt Injection (9Router Pro) — one injection per target coordinate:
// global, per API key, per variant (custom-named model), or per model+key
// — plus a template library (named prompts, copied into injections; never
// fired directly). Each entry is either a single system prompt or a
// scripted chat (turns).
// A variant is a custom name backed by one provider/model: picking the
// variant serves that model WITH the prompt; picking the raw model serves
// it WITHOUT any prompt, so the original model name is never disturbed.
// A variant name routes directly to its backing model — no combo object
// is created for it, so the Kombinasi page shows only combos the user made.
// GET    /api/prompt-injection             → { global, userPrompts, prompts, keyModelPrompts, variants, templates }
// GET    /api/prompt-injection?preview=1&model=<name>&keyId=<id> → { stack }
// PUT    /api/prompt-injection             → { global: entry|null }
//                                          | { template: {...} }  (upsert; id optional)
//                                          | { keyId, mode, content|turns, position, enabled, templateName? }
//                                          | { variant: { name, model, mode, content|turns, position, enabled, templateName? } }
//                                          | { keyId, model, mode, ... }  (model+key coordinate)
// DELETE /api/prompt-injection?variant=<name>        → variant
//        /api/prompt-injection?model=<name>           → model coordinate (legacy cleanup)
//        /api/prompt-injection?keyId=<id>             → key coordinate
//        /api/prompt-injection?keyId=<id>&model=<n>   → model+key coordinate
//        /api/prompt-injection?templateId=<id>        → template

const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

export async function GET(request) {
  try {
    // Migration failure must be visible in the log, not swallowed: the
    // maps below may still hold legacy model entries until it succeeds.
    await migrateModelPromptsToVariants().catch((e) =>
      console.error("Prompt injection migration failed:", e)
    );
    const [global, userPrompts, prompts, keyModelPrompts, variants, templates] = await Promise.all([
      getInjectGlobal(),
      getInjectUserPrompts(),
      getInjectModelPrompts(),
      getInjectKeyModelPrompts(),
      getInjectVariants(),
      getPromptTemplates(),
    ]);
    // Stack preview: exactly what one request would receive, in order.
    // Canonicalize alias-prefix forms (e.g. tokenharbor/...) to the
    // node-id form chat uses, so model/model+key scopes report exactly
    // as chat would resolve them. Bare variant names pass through
    // untouched; on any failure the raw input is used (fail-open).
    const params = new URL(request.url).searchParams;
    if (params.get("preview")) {
      const model = params.get("model") || "";
      let resolvedModel = model;
      try {
        if (model.includes("/")) {
          const routed = resolveRoutableBacking(model, await getProviderNodes().catch(() => []));
          if (typeof routed === "string" && routed) resolvedModel = routed;
        }
      } catch { /* fail-open: preview with the raw input */ }
      // Combo prompt (issue #2): when the previewed model names a combo,
      // its prompt joins the stack exactly as a live request would see it.
      // Bare variant names and provider/model ids never match a combo.
      let comboPrompt = null;
      let comboName = null;
      if (model && !model.includes("/")) {
        const combo = await getComboByName(model).catch((e) => {
          console.error("Prompt injection preview combo lookup failed:", e);
          return null;
        });
        if (combo?.prompt) {
          comboPrompt = combo.prompt;
          comboName = combo.name;
        }
      }
      const stack = selectPromptInjections(
        { global, byKey: userPrompts, byModel: prompts, byKeyModel: keyModelPrompts, byVariant: variants },
        {
          apiKeyId: params.get("keyId") || null,
          requestedModel: model,
          resolvedModel,
          bareModel: model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model,
          comboPrompt,
          comboName,
        }
      );
      return NextResponse.json({ stack });
    }
    // Built-in templates ship first, library-only. A stored template with
    // identical content hides its built-in twin, so the owner's own copy
    // never shows twice. Built-ins carry builtin:true; the client hides
    // Edit/Delete for them (Copy/apply still work).
    // Hash the whole entry shape, not just content: a chat-mode template
    // has no content, so content-only hashing would let any stored chat
    // template hide a chat built-in (both hash the empty string).
    const hashEntry = (t) =>
      createHash("sha256")
        .update(JSON.stringify({
          mode: t?.mode === "chat" ? "chat" : "single",
          content: typeof t?.content === "string" ? t.content : "",
          turns: Array.isArray(t?.turns)
            ? t.turns.map((x) => ({ role: x?.role || "", content: typeof x?.content === "string" ? x.content : "" }))
            : [],
        }))
        .digest("hex");
    const storedHashes = new Set(templates.map(hashEntry));
    const mergedTemplates = [
      ...BUILTIN_PROMPT_TEMPLATES.filter((b) => !storedHashes.has(hashEntry(b))),
      ...templates,
    ];
    return NextResponse.json({ global, userPrompts, prompts, keyModelPrompts, variants, templates: mergedTemplates });
  } catch (error) {
    console.error("Error fetching prompt injections:", error);
    return NextResponse.json({ error: "Failed to fetch prompt injections" }, { status: 500 });
  }
}

export async function PUT(request) {
  try {
    const body = await request.json().catch(() => null);
    if (!isPlainObject(body)) {
      return NextResponse.json({ error: "Body must be a JSON object" }, { status: 400 });
    }
    if ("global" in body) {
      if (body.global != null && !isPlainObject(body.global)) {
        return NextResponse.json({ error: "global must be an entry object or null" }, { status: 400 });
      }
      const saved = await setInjectGlobal(body.global || {});
      return NextResponse.json({ global: saved });
    }
    if ("template" in body && body.template != null && !isPlainObject(body.template)) {
      return NextResponse.json({ error: "template must be an object" }, { status: 400 });
    }
    if (isPlainObject(body.template)) {
      const saved = await upsertPromptTemplate(body.template);
      if (!saved) {
        return NextResponse.json(
          { error: "Template needs a name and a non-empty prompt" },
          { status: 400 }
        );
      }
      return NextResponse.json({ template: saved });
    }
    // Coordinates are trimmed before use: the setters trim too, so a
    // whitespace-padded keyId/model must not become a distinct target
    // (and a whitespace-only one is no target at all).
    const keyId = typeof body.keyId === "string" ? body.keyId.trim() : "";
    const model = typeof body.model === "string" ? body.model.trim() : "";
    const hasKey = !!keyId;
    const hasModel = !!model;
    // Variant: a custom name backed by one provider/model. The name is
    // the identity — it must not collide with an existing combo.
    if ("variant" in body && body.variant != null && !isPlainObject(body.variant)) {
      return NextResponse.json({ error: "variant must be an object" }, { status: 400 });
    }
    if (isPlainObject(body.variant)) {
      const v = body.variant;
      const name = typeof v.name === "string" ? v.name.trim() : "";
      if (!name || name.length > 80 || name.includes("/")) {
        return NextResponse.json(
          { error: "Variant needs a custom name without \"/\" and at most 80 characters (e.g. dahlunce)" },
          { status: 400 }
        );
      }
      if (isReservedVariantName(name)) {
        return NextResponse.json(
          { error: `Variant name "${name}" is reserved — pick another name` },
          { status: 400 }
        );
      }
      // PATCH-ABCE (C): a backing may be a combo name (no "/") as well as
      // a provider/model. A bare name must name an existing combo.
      if (typeof v.model !== "string" || !v.model.trim()) {
        return NextResponse.json(
          { error: "Variant needs a backing provider/model (e.g. dahl/deepseek-ai/DeepSeek-V4-Flash-0731) or a combo name" },
          { status: 400 }
        );
      }
      const backing = v.model.trim();
      // Collision/backing lookups are NOT fail-open: a lookup error must
      // surface as a 500, never as "no combo" (misleading 400) or as a
      // silently allowed name collision.
      if (!backing.includes("/")) {
        const combo = await getComboByName(backing);
        if (!combo) {
          return NextResponse.json(
            { error: `No combo named "${backing}" — pick a provider/model or an existing combo` },
            { status: 400 }
          );
        }
      }
      const existing = (await getInjectVariants())[name];
      if (!existing && (await getComboByName(name))) {
        return NextResponse.json(
          { error: `Name "${name}" is already used by a combo — pick another name` },
          { status: 400 }
        );
      }
      if (!existing) {
        const aliases = await getModelAliases();
        if (aliases && typeof aliases === "object" && name in aliases) {
          return NextResponse.json(
            { error: `Name "${name}" is already used by a model alias — pick another name` },
            { status: 400 }
          );
        }
      }
      const saved = await setInjectVariant(name, { ...v, name, model: backing });
      if (!saved) {
        return NextResponse.json(
          { error: "Failed to save variant (name collision or invalid backing)" },
          { status: 400 }
        );
      }
      return NextResponse.json({ variant: saved });
    }
    // Model targets no longer exist: an injection must use a custom name
    // (variant) so the original model name is never disturbed.
    if (hasModel && !hasKey) {
      return NextResponse.json(
        { error: "Model targets are now variants — give the injection a custom name (variant) instead" },
        { status: 400 }
      );
    }
    if (hasKey && hasModel) {
      const saved = await setInjectKeyModelPrompt(keyId, model, body);
      return NextResponse.json({ keyId, model, entry: saved });
    }
    if (hasKey) {
      const saved = await setInjectUserPrompt(keyId, body);
      return NextResponse.json({ keyId, entry: saved });
    }
    return NextResponse.json({ error: "Provide global, template, keyId, or variant" }, { status: 400 });
  } catch (error) {
    console.error("Error saving prompt injection:", error);
    return NextResponse.json({ error: "Failed to save prompt injection" }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const params = new URL(request.url).searchParams;
    // Trim like the setters do, so a padded coordinate still matches the
    // stored one instead of silently deleting nothing.
    const variant = (params.get("variant") || "").trim();
    const model = (params.get("model") || "").trim();
    const keyId = (params.get("keyId") || "").trim();
    const templateId = (params.get("templateId") || "").trim();
    // Exactly one coordinate: template/variant stand alone, model+keyId
    // is one coordinate. Ambiguous mixes are rejected, never guessed.
    const groups = [!!templateId, !!variant, !!(model || keyId)].filter(Boolean).length;
    if (groups > 1) {
      return NextResponse.json({ error: "Provide exactly one of variant, model, keyId, or templateId" }, { status: 400 });
    }
    let deleted = null;
    if (templateId) deleted = await deletePromptTemplate(templateId);
    else if (variant) deleted = await deleteInjectVariant(variant);
    else if (model && keyId) deleted = await deleteInjectKeyModelPrompt(keyId, model);
    else if (model) deleted = await deleteInjectModelPrompt(model);
    else if (keyId) deleted = await deleteInjectUserPrompt(keyId);
    else return NextResponse.json({ error: "Provide variant, model, keyId, or templateId" }, { status: 400 });
    // Nothing deleted is not a success: a stale/double delete must say
    // so instead of letting the UI toast "deleted" over a live entry.
    if (!deleted) {
      return NextResponse.json({ deleted: false, error: "Nothing to delete — target not found" }, { status: 404 });
    }
    return NextResponse.json({ deleted: true });
  } catch (error) {
    console.error("Error deleting prompt injection:", error);
    return NextResponse.json({ error: "Failed to delete prompt injection" }, { status: 500 });
  }
}

// pro-origin:eda94655596a
const __PRO_ORIGIN_EDA94655596A = "9router-pro-by-gienetic:eda94655596a";
void __PRO_ORIGIN_EDA94655596A;
