// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
// Shared validation for model-alias writes (PUT /api/models/alias and
// PUT /api/models). Canonical storage is { alias: "provider/model" }:
// the alias is a bare callable name (dispatch parses anything with "/"
// as provider/model, so a slashed alias could never resolve), and the
// target must be provider/model (a bare target — another alias or a
// combo name — is not chain-resolved at dispatch; it falls through to
// provider inference and 404s or misroutes).
const MAX_ALIAS_LENGTH = 200;
const MAX_MODEL_LENGTH = 500;
const WHITESPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f]/;

export function cleanModelAliasInput(body) {
  if (!body || typeof body !== "object") {
    return { error: "Model and alias required" };
  }
  const alias = typeof body.alias === "string" ? body.alias.trim() : "";
  const model = typeof body.model === "string" ? body.model.trim() : "";
  if (!alias || !model) {
    return { error: "Model and alias required" };
  }
  if (alias.length > MAX_ALIAS_LENGTH || alias.includes("/") || WHITESPACE_OR_CONTROL.test(alias)) {
    return { error: "Alias must be a single name without spaces or \"/\"" };
  }
  const slash = model.indexOf("/");
  if (
    model.length > MAX_MODEL_LENGTH ||
    slash <= 0 ||
    slash === model.length - 1 ||
    WHITESPACE_OR_CONTROL.test(model)
  ) {
    return { error: "Model must be in provider/model format" };
  }
  return { alias, model };
}

// Anti-shadow + anti-hijack checks, mirroring the combo/variant guards:
// dispatch resolves combos first, then variants, then aliases, so a NEW
// alias named like a combo/variant would be silently unreachable.
// Re-saving an existing alias is always allowed (same precedent as
// variants), but re-pointing it at a different model is a hijack of a
// name other configs may already call — that needs a delete first.
export function modelAliasConflict({ alias, model, aliases, combo, variants }) {
  const existing = aliases && typeof aliases === "object" ? aliases[alias] : undefined;
  const existingTarget = typeof existing === "string"
    ? existing
    : existing && typeof existing === "object" && existing.provider && existing.model
      ? `${existing.provider}/${existing.model}`
      : null;
  if (existingTarget && existingTarget !== model) {
    return { error: "Alias already in use for a different model", status: 409 };
  }
  if (!existingTarget) {
    if (combo) {
      return { error: "Alias is already used by a combo", status: 409 };
    }
    if (variants && typeof variants === "object" && alias in variants) {
      return { error: "Alias is already used by a variant", status: 409 };
    }
  }
  return null;
}

// pro-origin:8e7c20d547ea
const __PRO_ORIGIN_8E7C20D547EA = "9router-pro-by-gienetic:8e7c20d547ea";
void __PRO_ORIGIN_8E7C20D547EA;
