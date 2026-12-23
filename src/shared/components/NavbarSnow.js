"use client";

import { useEffect, useRef, useState } from "react";

// Temporary Christmas snow cap on the navbar (owner 2026-12-23).
// One continuous cap draped OVER the navbar top edge, like the snow
// caps in the owner's reference: it follows the top edge, wraps the
// rounded corners, and hangs down the front face with an irregular
// underside and soft, blunt rounded drips (never pointed icicles —
// owner 2026-12-23: "kok runcing runcing") — blue-grey shading below,
// white ridge highlight on top, contact shadow cast onto the pill.
// NOT separate mounds sitting on top (those read as clouds).
// The path is generated for the measured navbar width so icicles keep
// their real proportions on phone and laptop alike. Rendered only
// Dec 20-26 (Header.js gates it); the original theme is untouched.

const H = 42; // svg height; positioned top:-14px, so drips hang ~24px into the pill

// Catmull-Rom -> cubic Bezier smoothing through points.
function smooth(points) {
  if (points.length < 3) return points.map((p) => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  let d = "";
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)} `;
  }
  return d;
}

function buildCap(w) {
  // Top edge: droops at the rounded corners, broad flat undulation
  // along the top (no puffy bumps).
  const top = [
    [0, 21],
    [10, 15],
    [28, 11],
  ];
  const topSteps = Math.max(4, Math.round(w / 92));
  for (let i = 1; i < topSteps; i++) {
    const x = 28 + ((w - 56) * i) / topSteps;
    top.push([x, 9.5 + 3.4 * Math.sin(i * 1.7 + 0.6)]);
  }
  top.push([w - 28, 11], [w - 10, 15], [w, 21]);

  // Underside hanging on the front face: shallow scoops with soft,
  // blunt snow drips at irregular intervals. Each drip is a wide,
  // shallow lobe traced through several points around a rounded
  // bottom (like the drips in the owner's reference), never a
  // single pointed tip.
  const icicles = [0.13, 0.3, 0.47, 0.63, 0.79, 0.92]
    .map((f, i) => ({ x: w * f, tip: 35.2 + ((i * 7) % 3) * 0.9 }))
    .filter((ic) => ic.x > 52 && ic.x < w - 52);
  // Only lobe + scoop points (no dense sine samples — interleaving
  // those with lobe points made small sharp teeth along the edge).
  const bottom = [[16, 29]];
  let prevX = 16;
  for (const ic of icicles) {
    bottom.push([(prevX + ic.x - 19) / 2, 27.4]); // shallow scoop
    bottom.push(
      [ic.x - 19, 28.2],
      [ic.x - 12, 31.2],
      [ic.x - 6, ic.tip - 1.4],
      [ic.x, ic.tip],
      [ic.x + 6, ic.tip - 1.4],
      [ic.x + 12, 31.2],
      [ic.x + 19, 28.2],
    );
    prevX = ic.x + 19;
  }
  bottom.push([(prevX + w - 16) / 2, 27.4], [w - 16, 29]);
  const bottomRtl = [...bottom].reverse();

  const cap =
    `M${top[0][0]},${top[0][1]} ${smooth(top)} ` +
    `C${w + 1},26 ${w - 2},31.5 ${w - 8},33 ` + // right corner wrap, rounded
    `C${w - 13},31.5 ${w - 14},30 ${bottomRtl[0][0].toFixed(1)},${bottomRtl[0][1].toFixed(1)} ` +
    `${smooth(bottomRtl)} ` +
    `C14,30 13,31.5 8,33 C2,31.5 ${-1},26 0,21 Z`;

  const topLine = `M${top[0][0]},${top[0][1] + 2} ${smooth(top.map(([x, y]) => [x, y + 2]))}`;
  const bottomLine =
    `M${bottom[0][0].toFixed(1)},${bottom[0][1].toFixed(1)} ${smooth(bottom)}`;
  return { cap, topLine, bottomLine, icicles };
}

export default function NavbarSnow() {
  const ref = useRef(null);
  const [w, setW] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => setW(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cap = w >= 220 ? buildCap(w) : null;

  return (
    <div ref={ref} aria-hidden="true" className="navbar-snow-piles">
      {cap && (
        <svg
          className="navbar-snow-cap"
          viewBox={`0 0 ${w} ${H}`}
          preserveAspectRatio="none"
          fill="none"
        >
          <defs>
            <linearGradient id="navbar-snowcap-body" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="38%" stopColor="#f3f8ff" />
              <stop offset="72%" stopColor="#d9e7fa" />
              <stop offset="100%" stopColor="#a9c4e9" />
            </linearGradient>
            <clipPath id="navbar-snowcap-clip">
              <path d={cap.cap} />
            </clipPath>
            <filter id="navbar-snowcap-soft" x="-5%" y="-40%" width="110%" height="180%">
              <feGaussianBlur stdDeviation="1.6" />
            </filter>
          </defs>

          <path
            d={cap.cap}
            fill="url(#navbar-snowcap-body)"
            stroke="rgba(130,165,220,0.5)"
            strokeWidth="0.7"
            strokeLinejoin="round"
          />
          <g clipPath="url(#navbar-snowcap-clip)">
            {/* Blue-grey underside shading along the hanging edge */}
            <path
              d={cap.bottomLine}
              stroke="rgba(110,152,214,0.75)"
              strokeWidth="7"
              filter="url(#navbar-snowcap-soft)"
            />
            {/* White ridge highlight along the top */}
            <path
              d={cap.topLine}
              stroke="rgba(255,255,255,0.95)"
              strokeWidth="4"
              filter="url(#navbar-snowcap-soft)"
            />
            {/* Belly creases */}
            {[0.22, 0.55, 0.85].map((f) => (
              <path
                key={f}
                d={`M${(w * f).toFixed(1)},15 C${(w * f + 5).toFixed(1)},19 ${(w * f + 5).toFixed(1)},22 ${(w * f).toFixed(1)},25`}
                stroke="rgba(148,180,226,0.45)"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            ))}
            {/* Drip shading: short soft curve, stops well above the
                rounded bottom so it never reads as a spike */}
            {cap.icicles.map((ic) => (
              <path
                key={ic.x}
                d={`M${(ic.x - 3).toFixed(1)},28.5 C${(ic.x - 2).toFixed(1)},30.5 ${(ic.x + 2).toFixed(1)},30.5 ${(ic.x + 3).toFixed(1)},28.5`}
                stroke="rgba(140,175,225,0.45)"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            ))}
            {/* Sparkles */}
            {[0.18, 0.42, 0.68, 0.9].map((f, i) => (
              <circle
                key={f}
                cx={(w * f).toFixed(1)}
                cy={13 + (i % 2) * 4}
                r="1.1"
                fill="#ffffff"
                opacity="0.9"
              />
            ))}
          </g>
        </svg>
      )}
    </div>
  );
}
