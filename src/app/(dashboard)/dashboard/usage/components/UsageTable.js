"use client";

import { useState, useEffect, useCallback, useMemo, Fragment } from "react";
import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import { fmt, fmtCost, fmtTime } from "./format";

function SortIcon({ field, currentSort, currentOrder }) {
  if (currentSort !== field) return <span className="ml-1 opacity-20">↕</span>;
  return <span className="ml-1">{currentOrder === "asc" ? "↑" : "↓"}</span>;
}

SortIcon.propTypes = {
  field: PropTypes.string.isRequired,
  currentSort: PropTypes.string.isRequired,
  currentOrder: PropTypes.string.isRequired,
};

/**
 * Render 3 token or cost cells based on viewMode
 */
function ValueCells({ item, viewMode, isSummary = false }) {
  if (viewMode === "tokens") {
    return (
      <>
        <td className="px-3 py-3 sm:px-6 text-right text-text-muted">
          {isSummary && item.promptTokens === undefined ? "—" : fmt(item.promptTokens)}
        </td>
        <td className="px-3 py-3 sm:px-6 text-right text-text-muted">
          {item.cachedTokens ? fmt(item.cachedTokens) : "—"}
        </td>
        <td className="px-3 py-3 sm:px-6 text-right text-text-muted">
          {isSummary && item.completionTokens === undefined ? "—" : fmt(item.completionTokens)}
        </td>
        <td className="px-3 py-3 sm:px-6 text-right font-medium">
          {fmt(item.totalTokens)}
        </td>
      </>
    );
  }
  return (
    <>
      <td className="px-3 py-3 sm:px-6 text-right text-text-muted">
        {isSummary && item.inputCost === undefined ? "—" : fmtCost(item.inputCost)}
      </td>
      <td className="px-3 py-3 sm:px-6 text-right text-text-muted">
        {item.cachedCost ? fmtCost(item.cachedCost) : "—"}
      </td>
      <td className="px-3 py-3 sm:px-6 text-right text-text-muted">
        {isSummary && item.outputCost === undefined ? "—" : fmtCost(item.outputCost)}
      </td>
      <td className="px-3 py-3 sm:px-6 text-right font-medium text-warning">
        {fmtCost(item.totalCost || item.cost)}
      </td>
    </>
  );
}

ValueCells.propTypes = {
  item: PropTypes.object.isRequired,
  viewMode: PropTypes.string.isRequired,
  isSummary: PropTypes.bool,
};

/**
 * Reusable sortable usage table with expandable group rows.
 *
 * @param {object} props
 * @param {string} props.title - Table title
 * @param {Array} props.columns - Column definitions [{field, label}]
 * @param {Array} props.groupedData - Grouped data from groupDataByKey
 * @param {string} props.tableType - Table type key for sort URL params
 * @param {string} props.sortBy - Current sort field
 * @param {string} props.sortOrder - Current sort order
 * @param {function} props.onToggleSort - Sort toggle handler
 * @param {string} props.viewMode - "tokens" or "costs"
 * @param {string} props.storageKey - localStorage key for expanded state
 * @param {function} props.renderGroupLabel - Render group summary first cell content
 * @param {function} props.renderDetailCells - Render detail row custom cells (before value cells)
 * @param {function} props.renderSummaryCells - Render summary row cells after group label (placeholder cols)
 * @param {string} props.emptyMessage - Empty state message
 */
export default function UsageTable({
  title,
  columns,
  groupedData,
  tableType,
  sortBy,
  sortOrder,
  onToggleSort,
  viewMode,
  storageKey,
  renderDetailCells,
  renderSummaryCells,
  emptyMessage,
}) {
  // Expanded state is keyed by storageKey: switching table views must not
  // leak one view's expanded groups into another view's localStorage slot
  // (the old load/save effect pair did exactly that on view switch).
  const [expandedState, setExpandedState] = useState({ key: null, set: new Set() });
  const expanded = expandedState.key === storageKey ? expandedState.set : new Set();
  const [showAllGroups, setShowAllGroups] = useState(false);

  // Cap the initial render — "All" periods can hold thousands of groups.
  useEffect(() => { setShowAllGroups(false); }, [storageKey]);
  const visibleGroups = showAllGroups ? groupedData : groupedData.slice(0, 50);

  // Load expanded state from localStorage
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      setExpandedState({ key: storageKey, set: saved ? new Set(JSON.parse(saved)) : new Set() });
    } catch {
      setExpandedState({ key: storageKey, set: new Set() });
    }
  }, [storageKey]);

  // Save expanded state to localStorage — only once the state belongs to
  // this storageKey, so the pre-load empty set never overwrites the save.
  useEffect(() => {
    if (expandedState.key !== storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify([...expandedState.set]));
    } catch { /* private mode / quota: expansion just won't persist */ }
  }, [expandedState, storageKey]);

  const toggleGroup = useCallback((groupKey) => {
    setExpandedState((prev) => {
      const base = prev.key === storageKey ? prev.set : new Set();
      const next = new Set(base);
      if (next.has(groupKey)) next.delete(groupKey); else next.add(groupKey);
      return { key: storageKey, set: next };
    });
  }, [storageKey]);

  const valueColumns = useMemo(() => {
    if (viewMode === "tokens") {
      return [
        { field: "promptTokens", label: "Input Tokens" },
        { field: "cachedTokens", label: "Cached" },
        { field: "completionTokens", label: "Output Tokens" },
        { field: "totalTokens", label: "Total Tokens" },
      ];
    }
    // Sort fields must be the cost fields the cells render — these used to
    // point at promptTokens/completionTokens, so "Input Cost" sorted by
    // token count instead of cost.
    return [
      { field: "inputCost", label: "Input Cost (est.)" },
      { field: "cachedCost", label: "Cached Cost (est.)" },
      { field: "outputCost", label: "Output Cost (est.)" },
      { field: "totalCost", label: "Total Cost (est.)" },
    ];
  }, [viewMode]);

  const totalColSpan = columns.length + valueColumns.length;

  return (
    <Card className="overflow-hidden">
      {title ? (
        <div className="p-4 border-b border-border bg-bg-subtle/50">
          <h3 className="font-semibold">{title}</h3>
        </div>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-bg-subtle/30 text-text-muted uppercase text-xs">
            <tr>
              {columns.map((col) => (
                <th
                  key={col.field}
                  aria-sort={sortBy === col.field ? (sortOrder === "asc" ? "ascending" : "descending") : undefined}
                  className={`px-3 py-3 sm:px-6 hover:bg-bg-subtle/50 ${col.align === "right" ? "text-right" : ""}`}
                >
                  <button type="button" onClick={() => onToggleSort(tableType, col.field)} className="whitespace-nowrap font-inherit uppercase">
                    {col.label}{" "}
                    <SortIcon field={col.field} currentSort={sortBy} currentOrder={sortOrder} />
                  </button>
                </th>
              ))}
              {valueColumns.map((col) => (
                <th
                  key={col.field}
                  aria-sort={sortBy === col.field ? (sortOrder === "asc" ? "ascending" : "descending") : undefined}
                  className="px-3 py-3 sm:px-6 text-right hover:bg-bg-subtle/50"
                >
                  <button type="button" onClick={() => onToggleSort(tableType, col.field)} className="whitespace-nowrap font-inherit uppercase">
                    {col.label}{" "}
                    <SortIcon field={col.field} currentSort={sortBy} currentOrder={sortOrder} />
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {visibleGroups.map((group) => (
              <Fragment key={group.groupKey}>
                {/* Group summary row */}
                <tr
                  className="group-summary cursor-pointer hover:bg-bg-subtle/50 transition-colors"
                  onClick={() => toggleGroup(group.groupKey)}
                >
                  <td className="px-3 py-3 sm:px-6">
                    <div className="flex items-center gap-2">
                      <span className={`material-symbols-outlined text-[18px] text-text-muted transition-transform ${expanded.has(group.groupKey) ? "rotate-90" : ""}`}>
                        chevron_right
                      </span>
                      <span
                        className={`max-w-[180px] truncate font-medium transition-colors sm:max-w-[320px] ${group.summary.pending > 0 ? "text-primary" : ""}`}
                        title={group.groupKey}
                      >
                        {group.groupKey}
                      </span>
                    </div>
                  </td>
                  {renderSummaryCells(group)}
                  <ValueCells item={group.summary} viewMode={viewMode} isSummary />
                </tr>
                {/* Detail rows */}
                {expanded.has(group.groupKey) && group.items.map((item) => (
                  <tr
                    key={`detail-${item.key}`}
                    className="group-detail hover:bg-bg-subtle/20 transition-colors"
                  >
                    {renderDetailCells(item)}
                    <ValueCells item={item} viewMode={viewMode} />
                  </tr>
                ))}
              </Fragment>
            ))}
            {groupedData.length === 0 && (
              <tr>
                <td colSpan={totalColSpan} className="px-6 py-8 text-center text-text-muted">
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {!showAllGroups && groupedData.length > 50 && (
        <button
          type="button"
          onClick={() => setShowAllGroups(true)}
          className="w-full border-t border-border px-4 py-2.5 text-sm font-medium text-primary transition-colors hover:bg-bg-subtle/50"
        >
          Show all {fmt(groupedData.length)} groups
        </button>
      )}
    </Card>
  );
}

UsageTable.propTypes = {
  title: PropTypes.string.isRequired,
  columns: PropTypes.arrayOf(PropTypes.shape({
    field: PropTypes.string.isRequired,
    label: PropTypes.string.isRequired,
    align: PropTypes.string,
  })).isRequired,
  groupedData: PropTypes.array.isRequired,
  tableType: PropTypes.string.isRequired,
  sortBy: PropTypes.string.isRequired,
  sortOrder: PropTypes.string.isRequired,
  onToggleSort: PropTypes.func.isRequired,
  viewMode: PropTypes.string.isRequired,
  storageKey: PropTypes.string.isRequired,
  renderDetailCells: PropTypes.func.isRequired,
  renderSummaryCells: PropTypes.func.isRequired,
  emptyMessage: PropTypes.string.isRequired,
};

// Re-export formatters for existing importers (canonical home: ./format)
export { fmt, fmtCost, fmtTime };
