function modelType(model) {
  return model?.kind || model?.type || "llm";
}

// Does a picker row belong in a kind-filtered picker (image/tts/stt/
// embedding/imageToText/systemone)? Registry rows carry `kind`, custom
// rows carry the `type` they were added with — both must be honoured, or
// user-added models vanish from typed pickers (Nace Drex custom models
// missing from the System One combo picker). A custom row stored as
// "llm" on a single-kind provider (added through a generic add flow
// that defaults the type) can only be that provider's one kind, so it
// matches too; on multi-kind providers an "llm" row stays out of typed
// pickers, where it would be a wrong-modality pick.
export function modelMatchesKind(model, kindFilter, serviceKinds) {
  if (!kindFilter) return true;
  if (model?.isPlaceholder) return true;
  const kind = model?.kind || model?.type || null;
  if (kind === kindFilter) return true;
  if (
    model?.isCustom &&
    (!kind || kind === "llm") &&
    Array.isArray(serviceKinds) &&
    serviceKinds.length === 1 &&
    serviceKinds[0] === kindFilter
  ) return true;
  return false;
}

// Merge a passthrough provider's auto-detected live catalogue into the
// picker rows already built from aliases/custom/registry models. The
// provider page renders detected models as Available Models, so the
// combo picker must offer the same set — Kryzen Team Free showed 4
// available models but only its 1 registry seed in Add Model to Combo.
export function mergeDetectedPickerModels(combined = [], detected = [], alias) {
  const seen = new Set(combined.map((m) => m.value));
  const extra = [];
  for (const model of detected || []) {
    if (!model?.id || typeof model.id !== "string") continue;
    const value = `${alias}/${model.id}`;
    if (seen.has(value)) continue;
    seen.add(value);
    extra.push({ id: model.id, name: model.name || model.id, value });
  }
  return extra.length ? [...combined, ...extra] : combined;
}

export function getProviderCustomModelRows({
  customModels = [],
  modelAliases = {},
  providerAlias,
  builtInModels = [],
  type = "llm",
  includeLegacyAliases = true,
}) {
  const builtInIds = new Set(builtInModels.map((model) => model.id));
  const seenFullModels = new Set();
  const rows = [];

  for (const model of customModels) {
    if (!model?.id || model.providerAlias !== providerAlias) continue;
    const rowType = modelType(model);
    if (type && rowType !== type) continue;
    if (builtInIds.has(model.id)) continue;

    const fullModel = `${providerAlias}/${model.id}`;
    if (seenFullModels.has(fullModel)) continue;
    seenFullModels.add(fullModel);
    rows.push({
      id: model.id,
      name: model.name || model.id,
      fullModel,
      source: "custom",
      type: rowType,
    });
  }

  if (!includeLegacyAliases) return rows;

  const prefix = `${providerAlias}/`;
  for (const [alias, fullModel] of Object.entries(modelAliases || {})) {
    if (typeof fullModel !== "string" || !fullModel.startsWith(prefix)) continue;
    const id = fullModel.slice(prefix.length);
    if (!id || builtInIds.has(id) || seenFullModels.has(fullModel)) continue;

    seenFullModels.add(fullModel);
    rows.push({
      id,
      alias,
      fullModel,
      source: "legacyAlias",
      type: type || "llm",
    });
  }

  return rows;
}
