"use client";

import { useMemo, useState, useEffect, useCallback, useRef } from "react";
import PropTypes from "prop-types";
import {
  ReactFlow,
  Handle,
  Position,
  Controls,
  BaseEdge,
  getBezierPath,
  useStore,
  useUpdateNodeInternals,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { getProviderIconSrc, getNameIconSrc, getTypeBrandIconSrc, markProviderIconMissing } from "@/shared/utils/providerIcon";

// Force-stop FE animation if a provider stays active longer than this
const FE_ACTIVE_TIMEOUT_MS = 60000;
const FE_ACTIVE_TICK_MS = 1000;

function getProviderConfig(providerId) {
  return AI_PROVIDERS[providerId] || { color: "#6b7280", name: providerId };
}

// m5: full candidate chain for one provider entry — bundled id, then the
// custom display name (tokenharbor/tokenjuicr bundles), then the node
// type's brand mark (openai-compatible → openai). The old id-only lookup
// left every custom node on initials.
function getProviderImageUrl(p) {
  return getProviderIconSrc(p.provider)
    || getNameIconSrc(p.nodeName)
    || getTypeBrandIconSrc(p.providerType);
}

// Custom provider node - rectangle with image + name
function ProviderNode({ data }) {
  const { label, color, imageUrl, textIcon, active } = data;
  const [imgError, setImgError] = useState(false);
  return (
    <div
      className="flex items-center gap-2.5 px-4 py-2.5 rounded-[14px] border bg-surface transition-[border-color,box-shadow] duration-300"
      style={{
        borderColor: active ? color : "var(--color-border)",
        minWidth: "150px",
        // Active node sits raised: one soft dark shadow (depth, not glow).
        boxShadow: active ? "0 6px 18px rgba(0,0,0,0.4)" : undefined,
      }}
    >
      <Handle type="target" position={Position.Top} id="top" className="!bg-transparent !border-0 !w-0 !h-0" />
      <Handle type="target" position={Position.Bottom} id="bottom" className="!bg-transparent !border-0 !w-0 !h-0" />
      <Handle type="target" position={Position.Left} id="left" className="!bg-transparent !border-0 !w-0 !h-0" />
      <Handle type="target" position={Position.Right} id="right" className="!bg-transparent !border-0 !w-0 !h-0" />

      {/* Provider icon */}
      <div
        className="w-8 h-8 rounded-md flex items-center justify-center shrink-0"
        style={{ backgroundColor: `${color}15` }}
      >
        {imageUrl && !imgError ? (
          <img
            src={imageUrl}
            alt={label}
            className="w-6 h-6 rounded-sm object-contain"
            loading="lazy"
            decoding="async"
            onError={() => {
              const m = imageUrl?.match(/^\/providers\/([^/]+)\.png$/i);
              if (m) markProviderIconMissing(m[1]);
              setImgError(true);
            }}
          />
        ) : (
          <span className="text-sm font-bold" style={{ color }}>{textIcon}</span>
        )}
      </div>

      {/* Provider name */}
      <span className="text-sm font-medium truncate" style={{ color: active ? color : "var(--color-text-main)" }}>
        {label}
      </span>
      <span className="sr-only">{active ? "Active" : "Idle"}</span>

      {/* Active indicator: single static dot, no ping animation */}
      {active && (
        <span className="relative inline-flex rounded-full h-2 w-2 shrink-0" style={{ backgroundColor: color }} />
      )}
    </div>
  );
}

ProviderNode.propTypes = {
  data: PropTypes.object.isRequired,
};

// Center 9Router node — icon only: the Pro logo image itself (gradient
// square + syringe + PRO pill, public/logo-pro-v4.png). No circle, no text, no
// separate pill, no count badge — the logo carries the branding.
// 176px: deliberately dominant — this is the graph users screenshot, so the
// center mark must read clearly even at fitView scale on a phone. Flat 1px
// border ring only (no glow) so the edge stays defined on any background.
function RouterNode({ data }) {
  const powering = (data?.activeCount || 0) > 0;
  return (
    <div
      className="relative z-[1]"
      style={{ width: "176px", height: "176px" }}
    >
      {powering && <span aria-hidden className="topology-router-aura" />}
      <Handle type="source" position={Position.Top} id="top" className="!bg-transparent !border-0 !w-0 !h-0" />
      <Handle type="source" position={Position.Bottom} id="bottom" className="!bg-transparent !border-0 !w-0 !h-0" />
      <Handle type="source" position={Position.Left} id="left" className="!bg-transparent !border-0 !w-0 !h-0" />
      <Handle type="source" position={Position.Right} id="right" className="!bg-transparent !border-0 !w-0 !h-0" />

      <img
        src="/logo-pro-v4.png"
        alt="9Router Pro"
        className="w-full h-full rounded-[40px] object-cover"
        style={{ boxShadow: "0 0 0 1px var(--color-border), 0 12px 32px rgba(0,0,0,0.45)" }}
        loading="lazy"
        decoding="async"
      />
    </div>
  );
}

RouterNode.propTypes = {
  data: PropTypes.object.isRequired,
};

// Orbit ring — a hairline ellipse in flow space, so it pans and zooms with
// the nodes (a screen-space overlay would drift off the planets). Rendered
// first in the nodes array so it paints behind every node, and
// pointer-events-none so it is never interactive. Flat stroke only.
function OrbitRing({ data }) {
  const { rx, ry, opacity } = data;
  return (
    <div style={{ width: 2 * rx, height: 2 * ry, pointerEvents: "none" }}>
      <svg width={2 * rx} height={2 * ry} viewBox={`0 0 ${2 * rx} ${2 * ry}`}>
        <ellipse
          cx={rx}
          cy={ry}
          rx={rx}
          ry={ry}
          fill="none"
          stroke="var(--color-border)"
          strokeWidth={1}
          strokeOpacity={opacity}
        />
      </svg>
    </div>
  );
}

OrbitRing.propTypes = {
  data: PropTypes.object.isRequired,
};

// Edge: modern gradient line — a smooth bezier that fades from the
// router's violet (#8B5CF6) into the provider's own brand color, so each
// line reads as a connection between the two. Active edges get a two-layer
// "arus" (current) effect so a line in use is unmistakable at a glance:
//   1. Stream — short round white dashes flowing provider → router
//      (the live response stream), continuous and calm.
//   2. Comet — one bright rounded pulse that travels the whole line
//      (pathLength-normalized, so exactly one pulse per edge whatever its
//      length), the visible packet of the current.
//   3. Depth — the same gradient as a wider faint band under the base
//      line, so the active line reads as raised (flat layer, no blur).
//   Plus a soft dark shadow under the center logo and the active node.
//   All flat, no glow: depth comes from layering + dark shadows only.
// Last edges keep the gradient at lower opacity; idle edges stay a single
// faint static stroke; error edges stay solid red so the signal is
// unambiguous. No halo, plasma, particles, sparks, filters, glow, or
// shadow — flat strokes only. Both animations are CSS-only (no JS timers);
// under prefers-reduced-motion both overlays are hidden. The active flag
// is the same signal as the existing node dot (see ProviderTopology props).
function TopologyEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style = {},
  data,
}) {
  const [edgePath] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  const providerColor = data?.color || "#6b7280";
  const useGradient = data?.active || data?.last;
  const gradId = `topology-grad-${id}`;
  const stroke = data?.error
    ? "#ef4444"
    : useGradient
      ? `url(#${gradId})`
      : style.stroke || "var(--color-border)";
  return (
    <>
      {useGradient && (
        <defs>
          <linearGradient
            id={gradId}
            gradientUnits="userSpaceOnUse"
            x1={sourceX}
            y1={sourceY}
            x2={targetX}
            y2={targetY}
          >
            <stop offset="0%" stopColor={data?.active ? "#8B5CF6" : "#f59e0b"} />
            <stop offset="100%" stopColor={providerColor} />
          </linearGradient>
        </defs>
      )}
      {/* Depth layer (active only): the same gradient, wider and faint,
          under the base line — a flat band, not a blurred glow, so the
          active line reads as raised above the canvas. */}
      {data?.active && (
        <path
          d={edgePath}
          fill="none"
          stroke={`url(#${gradId})`}
          strokeOpacity={0.16}
          strokeWidth={7}
          strokeLinecap="round"
          pointerEvents="none"
        />
      )}
      <BaseEdge id={id} path={edgePath} style={{ ...style, stroke }} />
      {data?.active && (
        <>
          {/* Stream: continuous round dashes flowing provider → router */}
          <path
            d={edgePath}
            fill="none"
            stroke="#fff"
            strokeOpacity={0.4}
            strokeWidth={2}
            strokeLinecap="round"
            strokeDasharray="7 9"
            pointerEvents="none"
            className="topology-current-flow"
          />
          {/* Comet: one bright pulse travelling the whole line. pathLength
              normalizes the path to 100, so dasharray "16 84" is exactly one
              16%-long pulse whatever the edge length, and a 0→100px
              dashoffset loop moves it one full length per cycle. */}
          <path
            d={edgePath}
            fill="none"
            stroke="#fff"
            strokeOpacity={0.95}
            strokeWidth={3.5}
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray="16 84"
            pointerEvents="none"
            className="topology-current-comet"
          />
        </>
      )}
    </>
  );
}

TopologyEdge.propTypes = {
  id: PropTypes.string,
  sourceX: PropTypes.number,
  sourceY: PropTypes.number,
  targetX: PropTypes.number,
  targetY: PropTypes.number,
  sourcePosition: PropTypes.string,
  targetPosition: PropTypes.string,
  style: PropTypes.object,
  data: PropTypes.object,
};

const nodeTypes = { provider: ProviderNode, router: RouterNode, orbit: OrbitRing };
const edgeTypes = { topology: TopologyEdge };

// Grace period before forcing a DOM re-measure of nodes xyflow lost track of.
const REMEASURE_DELAY_MS = 250;

// Ids of rendered nodes that xyflow has no handle bounds for (= not measured).
const unmeasuredNodeIds = (s) => {
  const ids = [];
  s.nodeLookup.forEach((n) => {
    if (!n.hidden && !n.internals.handleBounds) ids.push(n.id);
  });
  return ids.join(",");
};

// Safety net, rendered inside <ReactFlow>. xyflow re-measures a node only when
// its ResizeObserver reports a size change; when it drops a measurement after
// that observer already reported, nothing fires again and the node stays
// hidden with its edges undrawn. If nodes are still unmeasured after a short
// grace period, measure them straight from the DOM.
function MeasurementGuard() {
  const missing = useStore(unmeasuredNodeIds);
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    if (!missing) return undefined;
    const id = setTimeout(() => updateNodeInternals(missing.split(",")), REMEASURE_DELAY_MS);
    return () => clearTimeout(id);
  }, [missing, updateNodeInternals]);
  return null;
}

// Arc-length table for one ellipse revolution (angle 0 → 2π). Nodes are
// placed by arc length, not by angle: on a wide ellipse equal angles bunch
// nodes at the left/right ends and spread them at top/bottom. Equal arc
// steps keep the gap between neighbours constant all the way round, so the
// ring looks balanced in a screenshot at any provider count.
function buildArcTable(rx, ry, steps = 720) {
  const table = [0];
  let total = 0;
  let px = rx;
  let py = 0;
  for (let i = 1; i <= steps; i++) {
    const a = (2 * Math.PI * i) / steps;
    const x = rx * Math.cos(a);
    const y = ry * Math.sin(a);
    total += Math.hypot(x - px, y - py);
    table.push(total);
    px = x;
    py = y;
  }
  return { table, total, steps };
}

function angleAtArcLength(arc, s) {
  const { table, total, steps } = arc;
  let target = ((s % total) + total) % total;
  let lo = 0;
  let hi = table.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (table[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  const i = Math.max(1, lo);
  const l0 = table[i - 1];
  const l1 = table[i];
  const f = l1 > l0 ? (target - l0) / (l1 - l0) : 0;
  return ((i - 1 + f) / steps) * 2 * Math.PI;
}

// Place N nodes evenly along an ellipse around the router center, with
// two flat hairline orbit rings in the same flow space: the main ring
// passes through the planet nodes, the inner ring adds depth. Ring extents
// stay inside the provider nodes' extents, so fitView bounds are unchanged.
function buildLayout(providers, activeSet, lastSet, errorSet) {
  const nodeW = 180;
  // ProviderNode renders px-4 py-2.5 + 32px icon + 2px border = 56px tall.
  // (The old 30px assumed only the text line and let neighbours overlap.)
  const nodeH = 56;
  const routerW = 176;
  const routerH = 176;
  const nodeGap = 24;

  const count = providers.length;

  // Compute rx so the ELLIPSE perimeter gives arc spacing >= nodeW + nodeGap.
  // (The old circle formula 2π·rx overestimates an ellipse's perimeter by
  // ~15%, which squeezed neighbours until their rects overlapped ~6px.)
  // Ramanujan: P ≈ π·rx·(3(1+r) − sqrt((3+r)(1+3r)) with r = ry/rx.
  const RATIO = 0.72;
  const PERIM_FACTOR =
    Math.PI * (3 * (1 + RATIO) - Math.sqrt((3 + RATIO) * (1 + 3 * RATIO)));
  const minRx = ((nodeW + nodeGap) * count) / PERIM_FACTOR;
  const rx = Math.max(320, minRx);
  // Rounder ellipse (~0.72, was 0.55): evens out arc spacing, fits a phone
  // portrait container better, and keeps the ring from looking squashed.
  const ry = Math.max(200, rx * RATIO);
  if (count === 0) {
    return {
      nodes: [{ id: "router", type: "router", position: { x: 0, y: 0 }, data: { activeCount: 0 }, draggable: false }],
      edges: [],
    };
  }

  const nodes = [];
  const edges = [];

  // Orbit rings first: they paint behind every node. Positioned so each
  // ellipse is centered on the router (origin).
  nodes.push({
    id: "orbit-main",
    type: "orbit",
    position: { x: -rx, y: -ry },
    data: { rx, ry, opacity: 0.55 },
    draggable: false,
    selectable: false,
  });
  nodes.push({
    id: "orbit-inner",
    type: "orbit",
    position: { x: -rx * 0.62, y: -ry * 0.62 },
    data: { rx: rx * 0.62, ry: ry * 0.62, opacity: 0.28 },
    draggable: false,
    selectable: false,
  });

  nodes.push({
    id: "router",
    type: "router",
    position: { x: -routerW / 2, y: -routerH / 2 },
    data: { activeCount: activeSet.size },
    draggable: false,
  });

  const edgeStyle = (active, last, error) => {
    // Stroke color comes from the gradient (TopologyEdge); here only
    // width + opacity per state. Error keeps its solid red stroke.
    if (error) return { stroke: "#ef4444", strokeWidth: 2.5, opacity: 0.9 };
    if (active) return { strokeWidth: 2.5, opacity: 1 };
    if (last) return { strokeWidth: 2, opacity: 0.7 };
    // Idle lines stay faint but visible (was 0.3/1px — nearly invisible in
    // screenshots); the ring should read as connected, not empty.
    return { stroke: "var(--color-border)", strokeWidth: 1.5, opacity: 0.4 };
  };

  // Even arc-length steps starting from the top (−π/2), clockwise.
  const arc = buildArcTable(rx, ry);
  const startArc = arc.table[Math.floor(arc.steps * 0.75)]; // angle 3π/2 == −π/2
  const stepLen = arc.total / count;

  providers.forEach((p, i) => {
    const config = getProviderConfig(p.provider);
    const active = activeSet.has(p.provider?.toLowerCase());
    const last = !active && lastSet.has(p.provider?.toLowerCase());
    const error = !active && errorSet.has(p.provider?.toLowerCase());
    const nodeId = `provider-${p.provider}`;
    const data = {
      label: (config.name !== p.provider ? config.name : null) || p.nodeName || p.name || p.provider,
      color: config.color || "#6b7280",
      imageUrl: getProviderImageUrl(p),
      textIcon: config.textIcon || (p.provider || "?").slice(0, 2).toUpperCase(),
      active,
    };

    const angle = angleAtArcLength(arc, startArc + i * stepLen);
    const cx = rx * Math.cos(angle);
    const cy = ry * Math.sin(angle);

    // Pick router handle closest to the node direction
    let sourceHandle, targetHandle;
    if (Math.abs(angle + Math.PI / 2) < Math.PI / 4 || Math.abs(angle - 3 * Math.PI / 2) < Math.PI / 4) {
      sourceHandle = "top"; targetHandle = "bottom";
    } else if (Math.abs(angle - Math.PI / 2) < Math.PI / 4) {
      sourceHandle = "bottom"; targetHandle = "top";
    } else if (cx > 0) {
      sourceHandle = "right"; targetHandle = "left";
    } else {
      sourceHandle = "left"; targetHandle = "right";
    }

    nodes.push({
      id: nodeId,
      type: "provider",
      position: { x: cx - nodeW / 2, y: cy - nodeH / 2 },
      data,
      draggable: false,
    });

    edges.push({
      id: `e-${nodeId}`,
      type: "topology",
      source: "router",
      sourceHandle,
      target: nodeId,
      targetHandle,
      // Flat static edge; React Flow animation stays off.
      animated: false,
      data: { active, last, error, color: config.color || "#6b7280" },
      style: edgeStyle(active, last, error),
    });
  });

  return { nodes, edges };
}

export default function ProviderTopology({ providers = [], activeRequests = [], lastProvider = "", errorProvider = "", loadError = false }) {
  // Serialize to stable string keys so useMemo only re-runs when values actually change
  const activeKey = useMemo(
    () => activeRequests.map((r) => r.provider?.toLowerCase()).filter(Boolean).sort().join(","),
    [activeRequests]
  );
  const lastKey = lastProvider?.toLowerCase() || "";
  const errorKey = errorProvider?.toLowerCase() || "";

  const rawActiveSet = useMemo(() => new Set(activeKey ? activeKey.split(",") : []), [activeKey]);
  const lastSet = useMemo(() => new Set(lastKey ? [lastKey] : []), [lastKey]);
  const errorSet = useMemo(() => new Set(errorKey ? [errorKey] : []), [errorKey]);

  // Track firstSeen per active provider; drop provider if running too long (BE stuck)
  const firstSeenRef = useRef({});
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const seen = firstSeenRef.current;
    const now = Date.now();
    for (const p of rawActiveSet) {
      if (!seen[p]) seen[p] = now;
    }
    for (const p of Object.keys(seen)) {
      if (!rawActiveSet.has(p)) delete seen[p];
    }
  }, [rawActiveSet]);

  // Carry xyflow's own measurements across layout rebuilds. buildLayout returns
  // fresh node objects on every activity change; without `measured` on them,
  // xyflow discards each node's size and handle bounds, hides the node and
  // drops its edges until a ResizeObserver re-measure that can be missed
  // (see MeasurementGuard). Persisting the reported dimensions keeps nodes
  // measured, edges drawn and fitView aware of every node.
  const [measuredById, setMeasuredById] = useState({});
  const onNodesChange = useCallback((changes) => {
    const updates = {};
    let any = false;
    for (const c of changes) {
      if (c.type === "dimensions" && c.dimensions?.width > 0 && c.dimensions?.height > 0) {
        updates[c.id] = { width: c.dimensions.width, height: c.dimensions.height };
        any = true;
      }
    }
    if (!any) return;
    setMeasuredById((prev) => {
      const changed = Object.entries(updates).some(([id, d]) => prev[id]?.width !== d.width || prev[id]?.height !== d.height);
      return changed ? { ...prev, ...updates } : prev;
    });
  }, []);

  useEffect(() => {
    if (rawActiveSet.size === 0) return;
    // Tick only drives the 60s force-stop check; re-rendering the whole
    // ReactFlow layout every second in a hidden tab is pure waste.
    const id = setInterval(() => {
      if (!document.hidden) setTick((t) => t + 1);
    }, FE_ACTIVE_TICK_MS);
    return () => clearInterval(id);
  }, [rawActiveSet]);

  const activeSet = useMemo(() => {
    const now = Date.now();
    const filtered = new Set();
    for (const p of rawActiveSet) {
      const ts = firstSeenRef.current[p];
      if (!ts || now - ts < FE_ACTIVE_TIMEOUT_MS) filtered.add(p);
    }
    return filtered;
  }, [rawActiveSet, tick]);

  const { nodes: layoutNodes, edges } = useMemo(
    () => buildLayout(providers, activeSet, lastSet, errorSet),
    [providers, activeSet, lastSet, errorSet]
  );
  const nodes = useMemo(
    () => layoutNodes.map((n) => (measuredById[n.id] ? { ...n, measured: measuredById[n.id] } : n)),
    [layoutNodes, measuredById]
  );

  // Stable key — only remount when provider list changes
  const providersKey = useMemo(
    () => providers.map((p) => p.provider).sort().join(","),
    [providers]
  );

  const rfInstance = useRef(null);
  const containerRef = useRef(null);
  const fitOpts = { padding: 0.2, duration: 200 };
  const onInit = useCallback((instance) => {
    rfInstance.current = instance;
    setTimeout(() => instance.fitView(fitOpts), 50);
  }, []);

  // Re-fit on container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let timer;
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (rfInstance.current) rfInstance.current.fitView(fitOpts);
      }, 120);
    });
    ro.observe(el);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  // Re-fit when node count/layout changes
  useEffect(() => {
    if (rfInstance.current) {
      const id = setTimeout(() => rfInstance.current.fitView(fitOpts), 50);
      return () => clearTimeout(id);
    }
  }, [nodes.length]);

  return (
    <div ref={containerRef} className="h-[320px] w-full min-w-0 rounded-lg border border-border bg-bg sm:h-[480px]">
      {/* Current keyframes for active edges. Stream: dash period is 16px
          (7 dash + 9 gap), so 0 → 16px loops seamlessly. Positive
          dashoffset moves dashes toward the path start (the router),
          i.e. flow direction is provider → router. Comet: pathLength is
          100, so 0 → 100px is exactly one full traversal per cycle. */}
      <style>{`
        @keyframes topology-current-flow {
          from { stroke-dashoffset: 0; }
          to { stroke-dashoffset: 16px; }
        }
        .topology-current-flow {
          animation: topology-current-flow 1s linear infinite;
        }
        @keyframes topology-current-comet {
          from { stroke-dashoffset: 0; }
          to { stroke-dashoffset: 100px; }
        }
        .topology-current-comet {
          animation: topology-current-comet 1.6s linear infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .topology-current-flow, .topology-current-comet { animation: none; display: none; }
        }
      `}</style>
      {providers.length === 0 ? (
        <div className="h-full flex items-center justify-center text-text-muted text-sm">
          {loadError ? "Failed to load providers — try refreshing the page." : "No providers connected"}
        </div>
      ) : (
        <ReactFlow
          key={providersKey}
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={fitOpts}
          minZoom={0.1}
          maxZoom={2}
          onInit={onInit}
          proOptions={{ hideAttribution: true }}
          panOnDrag
          zoomOnScroll
          zoomOnPinch
          zoomOnDoubleClick
          preventScrolling={false}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
        >
          <Controls showInteractive={false} className="react-flow-controls-custom" />
          <MeasurementGuard />
        </ReactFlow>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-3 px-1 text-[11px] text-text-muted">
        <span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-4 rounded-full bg-gradient-to-r from-primary to-cyan-400" />Active</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-4 rounded-full bg-red-500" />Error</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-4 rounded-full bg-border" />Idle</span>
      </div>
    </div>
  );
}

ProviderTopology.propTypes = {
  providers: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    provider: PropTypes.string,
    name: PropTypes.string,
    nodeName: PropTypes.string,
    providerType: PropTypes.string,
  })),
  activeProviders: PropTypes.arrayOf(PropTypes.string),
  errorProvider: PropTypes.string,
  loadError: PropTypes.bool,
};
