"use client";

import { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";
import { getProviderCustomModelRows } from "@/shared/utils/providerCustomModels";
import { classifyTestError, getStageLabel } from "@/shared/utils/testErrorStage";
function CompatibleModelRow({ modelId, fullModel, copied, onCopy, onDeleteAlias, onTest, testStatus, testDetail, isTesting }) {
  const borderColor = testStatus === "ok"
    ? "border-green-500/40"
    : testStatus === "error"
    ? "border-red-500/40"
    : "border-border";

  const iconColor = testStatus === "ok"
    ? "#22c55e"
    : testStatus === "error"
    ? "#ef4444"
    : undefined;

  return (
    <div className={`flex items-center gap-3 p-3 rounded-lg border ${borderColor} hover:bg-sidebar/50`}>
      <span
        className="material-symbols-outlined text-base text-text-muted"
        style={iconColor ? { color: iconColor } : undefined}
      >
        {testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy"}
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate">{modelId}</p>
        <div className="flex items-center gap-1 mt-1">
          <code className="text-xs text-text-muted font-mono bg-sidebar px-1.5 py-0.5 rounded">{fullModel}</code>
          <div className="relative group/btn">
            <button
              onClick={() => onCopy(fullModel, `model-${modelId}`)}
              className="p-0.5 hover:bg-sidebar rounded text-text-muted hover:text-primary"
            >
              <span className="material-symbols-outlined text-sm">
                {copied === `model-${modelId}` ? "check" : "content_copy"}
              </span>
            </button>
            <span className="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
              {copied === `model-${modelId}` ? "Copied!" : "Copy"}
            </span>
          </div>
          {onTest && (
            <div className="relative group/btn">
              <button
                onClick={onTest}
                disabled={isTesting}
                className="p-0.5 hover:bg-sidebar rounded text-text-muted hover:text-primary transition-colors"
              >
                <span className="material-symbols-outlined text-sm" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
                  {isTesting ? "progress_activity" : "science"}
                </span>
              </button>
              <span className="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
                {isTesting ? "Testing..." : "Test"}
              </span>
            </div>
          )}
        </div>
        {testStatus === "error" && testDetail?.message ? (
          <p className="mt-1 text-xs text-red-500 break-words">{getStageLabel(testDetail.stage)}: {testDetail.message}{testDetail.latencyMs != null ? ` (${testDetail.latencyMs} ms)` : ""}</p>
        ) : null}
      </div>
      <button
        onClick={onDeleteAlias}
        className="p-1 hover:bg-red-50 rounded text-red-500"
        title="Remove model"
      >
        <span className="material-symbols-outlined text-sm">delete</span>
      </button>
    </div>
  );
}

export default function CompatibleModelsSection({ providerStorageAlias, providerDisplayAlias, modelAliases, customModels, copied, onCopy, onDeleteAlias, onAddCustomModel, onDeleteCustomModel, connections, isAnthropic }) {
  const notify = useNotificationStore();
  const [newModel, setNewModel] = useState("");
  const [adding, setAdding] = useState(false);
  const [testingModelId, setTestingModelId] = useState(null);
  const [modelTestResults, setModelTestResults] = useState({});
  // Auto-detection from the provider's /models endpoint (server route
  // /api/providers/[connectionId]/models handles both OpenAI and
  // Anthropic shapes). Runs on its own when a connection exists; the
  // manual input below stays as the fallback.
  const [detected, setDetected] = useState([]);
  const [detectState, setDetectState] = useState("idle"); // idle|loading|done|error
  const [detectError, setDetectError] = useState("");
  const [addingDetectedId, setAddingDetectedId] = useState(null);
  const [addingAllDetected, setAddingAllDetected] = useState(false);
  const detectedForRef = useRef(null);

  const handleTestModel = async (modelId) => {
    if (testingModelId) return;
    setTestingModelId(modelId);
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerStorageAlias}/${modelId}` }),
      });
      const data = await res.json();
      const detail = {
        status: data.ok ? "ok" : "error",
        stage: data.stage || classifyTestError({ status: data.status, error: data.error }).stage,
        message: data.error || "",
        latencyMs: data.latencyMs ?? null,
        testedAt: new Date().toISOString(),
      };
      setModelTestResults((prev) => ({ ...prev, [modelId]: detail }));
    } catch {
      setModelTestResults((prev) => ({ ...prev, [modelId]: { status: "error", stage: "unknown", message: "Network error", latencyMs: null, testedAt: new Date().toISOString() } }));
    } finally {
      setTestingModelId(null);
    }
  };

  const allModels = getProviderCustomModelRows({
    customModels,
    modelAliases,
    providerAlias: providerStorageAlias,
    type: "llm",
  });

  const handleAdd = async () => {
    if (!newModel.trim() || adding) return;
    const modelId = newModel.trim();
    if (allModels.some((model) => model.id === modelId)) {
      notify.warning("Model already exists for this provider.");
      return;
    }

    setAdding(true);
    try {
      await onAddCustomModel(modelId);
      setNewModel("");
    } catch (error) {
      console.log("Error adding model:", error);
      notify.error("Failed: adding model");
    } finally {
      setAdding(false);
    }
  };

  const activeConnection = connections.find((conn) => conn.isActive !== false);
  const canImport = !!activeConnection;

  const detectModels = async () => {
    if (!activeConnection) return;
    setDetectState("loading");
    setDetectError("");
    try {
      const res = await fetch(`/api/providers/${activeConnection.id}/models`);
      const data = await res.json();
      if (!res.ok) {
        setDetectState("error");
        setDetectError(data.error || "Detection failed");
        return;
      }
      const ids = [...new Set(
        (data.models || []).map((m) => m.id || m.name || m.model).filter(Boolean)
      )];
      setDetected(ids);
      setDetectState("done");
    } catch {
      setDetectState("error");
      setDetectError("Could not reach the models endpoint");
    }
  };

  // Auto-detect once per connection — no button hunting.
  useEffect(() => {
    if (!activeConnection) return;
    if (detectedForRef.current === activeConnection.id) return;
    detectedForRef.current = activeConnection.id;
    detectModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConnection?.id]);

  const detectedNotAdded = detected.filter((id) => !allModels.some((m) => m.id === id));

  const handleAddDetected = async (modelId) => {
    if (addingDetectedId) return;
    setAddingDetectedId(modelId);
    try {
      await onAddCustomModel(modelId);
    } catch (error) {
      console.log("Error adding detected model:", error);
      notify.error("Failed: adding detected model");
    } finally {
      setAddingDetectedId(null);
    }
  };

  const handleAddAllDetected = async () => {
    if (addingAllDetected) return;
    setAddingAllDetected(true);
    try {
      for (const modelId of detectedNotAdded) {
        await onAddCustomModel(modelId);
      }
    } catch (error) {
      console.log("Error adding detected models:", error);
      notify.error("Failed: adding detected models");
    } finally {
      setAddingAllDetected(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-text-muted">
        Models are detected automatically from this provider&apos;s /models endpoint —
        add them with one click, or type a model ID manually below.
      </p>

      {canImport ? (
        <div className="rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="material-symbols-outlined text-[18px] text-primary">radar</span>
            <span className="text-sm font-medium">Detected models</span>
            {detectState === "done" && (
              <span className="text-xs text-text-muted">({detected.length} found)</span>
            )}
            <span className="flex-1" />
            {detectState === "done" && detectedNotAdded.length > 0 && (
              <Button size="sm" variant="secondary" onClick={handleAddAllDetected} disabled={addingAllDetected}>
                {addingAllDetected ? "Adding..." : `Add all (${detectedNotAdded.length})`}
              </Button>
            )}
            <button
              type="button"
              onClick={detectModels}
              disabled={detectState === "loading"}
              title="Detect again"
              className="flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-text-muted transition-colors hover:bg-black/5 hover:text-primary disabled:opacity-50 dark:hover:bg-white/5"
            >
              <span className={`material-symbols-outlined text-[16px] ${detectState === "loading" ? "animate-spin" : ""}`}>
                {detectState === "loading" ? "progress_activity" : "refresh"}
              </span>
              {detectState === "loading" ? "Detecting..." : "Refresh"}
            </button>
          </div>

          {detectState === "error" && (
            <p className="mt-2 text-xs text-red-500">
              Auto-detect failed: {detectError}. You can still add models manually below.
            </p>
          )}
          {detectState === "done" && detected.length === 0 && (
            <p className="mt-2 text-xs text-text-muted">
              The endpoint returned no models — add them manually below.
            </p>
          )}
          {detected.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {detected.map((id) => {
                const isAdded = allModels.some((m) => m.id === id);
                if (isAdded) {
                  return (
                    <span
                      key={id}
                      className="flex items-center gap-1 rounded-xl border border-primary/40 bg-primary/10 px-2 py-1 font-mono text-xs text-primary"
                    >
                      <span className="material-symbols-outlined text-[12px]">check</span>
                      {id}
                    </span>
                  );
                }
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => handleAddDetected(id)}
                    disabled={addingDetectedId === id || addingAllDetected}
                    title="Add this model"
                    className="flex items-center gap-1 rounded-xl border border-border bg-surface px-2 py-1 font-mono text-xs transition-colors hover:border-primary/50 hover:text-primary disabled:opacity-50"
                  >
                    <span className="material-symbols-outlined text-[12px]">
                      {addingDetectedId === id ? "progress_activity" : "add"}
                    </span>
                    {id}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <p className="text-xs text-text-muted">
          Add a connection to enable auto-detection from /models.
        </p>
      )}

      <div className="flex items-end gap-2 flex-wrap">
        <div className="flex-1 min-w-[240px]">
          <label htmlFor="new-compatible-model-input" className="text-xs text-text-muted mb-1 block">Model ID (manual)</label>
          <input
            id="new-compatible-model-input"
            type="text"
            value={newModel}
            onChange={(e) => setNewModel(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
            placeholder={isAnthropic ? "claude-3-opus-20240229" : "gpt-4o"}
            className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background focus:outline-none focus:border-primary"
          />
        </div>
        <Button size="sm" icon="add" onClick={handleAdd} disabled={!newModel.trim() || adding}>
          {adding ? "Adding..." : "Add"}
        </Button>
      </div>

      {allModels.length > 0 && (
        <div className="flex flex-col gap-3">
          {allModels.map(({ id, alias, source }) => (
            <CompatibleModelRow
              key={`${source}-${providerStorageAlias}/${id}`}
              modelId={id}
              fullModel={`${providerDisplayAlias}/${id}`}
              copied={copied}
              onCopy={onCopy}
              onDeleteAlias={() => source === "custom" ? onDeleteCustomModel(id) : onDeleteAlias(alias)}
              onTest={connections.length > 0 ? () => handleTestModel(id) : undefined}
              testStatus={modelTestResults[id]?.status}
              testDetail={modelTestResults[id]}
              isTesting={testingModelId === id}
            />
          ))}
        </div>
      )}
    </div>
  );
}

CompatibleModelsSection.propTypes = {
  providerStorageAlias: PropTypes.string.isRequired,
  providerDisplayAlias: PropTypes.string.isRequired,
  modelAliases: PropTypes.object.isRequired,
  customModels: PropTypes.arrayOf(PropTypes.object),
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  onDeleteAlias: PropTypes.func.isRequired,
  onAddCustomModel: PropTypes.func.isRequired,
  onDeleteCustomModel: PropTypes.func.isRequired,
  connections: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    isActive: PropTypes.bool,
  })).isRequired,
  isAnthropic: PropTypes.bool,
};
