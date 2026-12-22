import PropTypes from "prop-types";
import { CapacityBadges } from "@/shared/components";
import { getStageLabel } from "@/shared/utils/testErrorStage";

export default function ModelRow({ model, fullModel, alias, copied, onCopy, testStatus, testDetail, isCustom, isFree, isAvailable, onDeleteAlias, onTest, isTesting, onDisable, onEdit, caps, thinkingSuffix }) {
  const displayModel = thinkingSuffix ? `${fullModel}(${thinkingSuffix})` : fullModel;
  // Community supply lanes (Kryzen Team Free) auto-detect their models
  // from the upstream catalogue, so a listed model is available by
  // definition — green check like the old row, until a test says
  // otherwise (error still wins and turns the row red).
  const showCheck = testStatus === "ok" || (isAvailable && testStatus !== "error");
  const borderColor = showCheck
    ? "border-green-500/40"
    : testStatus === "error"
    ? "border-red-500/40"
    : "border-border";

  const iconColor = showCheck
    ? "#22c55e"
    : testStatus === "error"
    ? "#ef4444"
    : undefined;

  return (
    <div className={`group w-full sm:w-auto min-w-0 max-w-full rounded-xl border px-3 py-2.5 ${borderColor} hover:bg-sidebar/50`}>
      <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2.5">
        <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
        <span
          className="material-symbols-outlined shrink-0 text-lg"
          style={iconColor ? { color: iconColor } : undefined}
          aria-hidden="true"
        >
          {showCheck ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy"}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <code title={displayModel} className="block max-w-full truncate rounded-md bg-sidebar px-1.5 py-0.5 font-mono text-xs text-text-muted sm:max-w-[360px]">{displayModel}</code>
          <span className="flex min-w-0 items-center text-[11px] gap-1 pl-1">
            {model.name && <span className="truncate text-[11px] text-text-muted/80">{model.name}</span>}
            <CapacityBadges caps={caps} colorOverride="text-text-muted/70" size={12} />
          </span>
          {testStatus === "error" && testDetail?.message ? (
            <p className="text-xs text-red-500 break-words">{getStageLabel(testDetail.stage)}: {testDetail.message}{testDetail.latencyMs != null ? ` (${testDetail.latencyMs} ms)` : ""}</p>
          ) : null}
        </div>
        </div>
        <div className="flex shrink-0 items-center justify-end gap-0.5 sm:gap-1">
          {onTest && (
            <div className="relative shrink-0 group/btn">
              <button
                onClick={onTest}
                disabled={isTesting}
                className={`flex size-8 items-center justify-center rounded-lg text-text-muted transition-opacity hover:bg-sidebar hover:text-primary`}
              >
                <span className="material-symbols-outlined text-sm" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
                  {isTesting ? "progress_activity" : "science"}
                </span>
              </button>
              <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
                {isTesting ? "Testing..." : "Test"}
              </span>
            </div>
          )}
          <div className="relative shrink-0 group/btn">
            <button
              onClick={() => onCopy(displayModel, `model-${model.id}`)}
              className="flex size-8 items-center justify-center rounded-lg text-text-muted hover:bg-sidebar hover:text-primary"
            >
              <span className="material-symbols-outlined text-sm">
                {copied === `model-${model.id}` ? "check" : "content_copy"}
              </span>
            </button>
            <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
              {copied === `model-${model.id}` ? "Copied!" : "Copy"}
            </span>
          </div>
          {onEdit && (
            <div className="relative shrink-0 group/btn">
              <button
                onClick={onEdit}
                className="flex size-8 items-center justify-center rounded-lg text-text-muted transition-opacity hover:bg-sidebar hover:text-primary"
                title="Edit model capabilities"
              >
                <span className="material-symbols-outlined text-sm">edit</span>
              </button>
              <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
                Edit
              </span>
            </div>
          )}
          {isCustom ? (
            <button
              onClick={onDeleteAlias}
              className="flex size-8 items-center justify-center rounded-lg text-text-muted transition-opacity hover:bg-red-500/10 hover:text-red-500"
              title="Remove custom model"
            >
              <span className="material-symbols-outlined text-sm">close</span>
            </button>
          ) : onDisable ? (
            <button
              onClick={onDisable}
              className="flex size-8 items-center justify-center rounded-lg text-text-muted transition-opacity hover:bg-red-500/10 hover:text-red-500"
              title="Disable this model"
            >
              <span className="material-symbols-outlined text-sm">close</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

ModelRow.propTypes = {
  model: PropTypes.shape({
    id: PropTypes.string.isRequired,
  }).isRequired,
  fullModel: PropTypes.string.isRequired,
  alias: PropTypes.string,
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  testStatus: PropTypes.oneOf(["ok", "error"]),
  testDetail: PropTypes.object,
  isCustom: PropTypes.bool,
  isFree: PropTypes.bool,
  isAvailable: PropTypes.bool,
  onDeleteAlias: PropTypes.func,
  onTest: PropTypes.func,
  isTesting: PropTypes.bool,
  onDisable: PropTypes.func,
  onEdit: PropTypes.func,
  caps: PropTypes.object,
  thinkingSuffix: PropTypes.string,
};
