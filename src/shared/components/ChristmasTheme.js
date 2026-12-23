"use client";
// 9Router Pro — TEMPORARY Christmas theme (owner order 2026-12-23).
// Active only 20–26 Dec (local time); auto-off after Christmas, back to
// the original theme with zero code change. Full removal = revert the
// commit that added this file. Pure decoration: pointer-events none,
// respects prefers-reduced-motion, no layout impact.
import { useEffect, useState } from "react";

function isChristmasSeason(d = new Date()) {
  return d.getMonth() === 11 && d.getDate() >= 20 && d.getDate() <= 26;
}

// Deterministic pseudo-random so SSR/CSR markup matches.
function rand(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

const FLAKES = Array.from({ length: 70 }, (_, i) => ({
  left: rand(i + 1) * 100,
  size: 3 + rand(i + 101) * 6,
  delay: -rand(i + 201) * 18,
  duration: 9 + rand(i + 301) * 10,
  drift: (rand(i + 401) - 0.5) * 90,
  opacity: 0.35 + rand(i + 501) * 0.6,
}));

const BULB_COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#38bdf8", "#f472b6", "#facc15"];
const BULBS = Array.from({ length: 36 }, (_, i) => ({
  color: BULB_COLORS[i % BULB_COLORS.length],
  delay: (i % 6) * 0.28,
  sag: Math.sin((i / 35) * Math.PI * 6) * 7,
}));

export default function ChristmasTheme() {
  const [on, setOn] = useState(false);

  useEffect(() => {
    const active = isChristmasSeason();
    setOn(active);
    document.documentElement.classList.toggle("xmas", active);
    if (!active) return;
    const prevTitle = document.title;
    if (!prevTitle.startsWith("🎄")) document.title = `🎄 ${prevTitle}`;
    const icon = document.querySelector('link[rel="icon"]');
    const prevIcon = icon?.getAttribute("href");
    if (icon) icon.setAttribute("href", "/favicon-xmas.svg");
    return () => {
      document.documentElement.classList.remove("xmas");
      document.title = prevTitle;
      if (icon && prevIcon) icon.setAttribute("href", prevIcon);
    };
  }, []);

  if (!on) return null;

  return (
    <div className="xmas-overlay" aria-hidden="true">
      {/* Garland lights across the top */}
      <div className="xmas-garland">
        {BULBS.map((b, i) => (
          <span
            key={i}
            className="xmas-bulb"
            style={{
              background: b.color,
              color: b.color,
              animationDelay: `${b.delay}s`,
              transform: `translateY(${b.sag}px)`,
            }}
          />
        ))}
      </div>

      {/* Falling snow */}
      {FLAKES.map((f, i) => (
        <span
          key={i}
          className="xmas-flake"
          style={{
            left: `${f.left}%`,
            width: f.size,
            height: f.size,
            opacity: f.opacity,
            animationDelay: `${f.delay}s`,
            animationDuration: `${f.duration}s`,
            "--xmas-drift": `${f.drift}px`,
          }}
        />
      ))}

      {/* Tree + gifts, bottom-right corner */}
      <svg className="xmas-tree" viewBox="0 0 140 170" fill="none">
        <polygon points="70,8 96,52 44,52" fill="#15803d" />
        <polygon points="70,34 106,86 34,86" fill="#16a34a" />
        <polygon points="70,64 116,122 24,122" fill="#15803d" />
        <rect x="62" y="122" width="16" height="16" rx="2" fill="#92400e" />
        <path d="M70 0l3.2 6.6 7.3 1-5.3 5.1 1.3 7.2L70 16.5l-6.5 3.4 1.3-7.2-5.3-5.1 7.3-1z" fill="#facc15" />
        {[
          [70, 44, "#ef4444"], [56, 66, "#facc15"], [84, 70, "#38bdf8"],
          [48, 98, "#f472b6"], [70, 92, "#ef4444"], [92, 102, "#facc15"],
          [60, 114, "#38bdf8"], [82, 118, "#f472b6"],
        ].map(([cx, cy, fill], i) => (
          <circle key={i} cx={cx} cy={cy} r="4" fill={fill} className="xmas-ornament" style={{ animationDelay: `${i * 0.3}s` }} />
        ))}
        {/* gifts */}
        <g>
          <rect x="8" y="140" width="30" height="24" rx="3" fill="#dc2626" />
          <rect x="20" y="140" width="6" height="24" fill="#facc15" />
          <rect x="8" y="149" width="30" height="5" fill="#facc15" />
          <rect x="100" y="144" width="26" height="20" rx="3" fill="#2563eb" />
          <rect x="110" y="144" width="6" height="20" fill="#f8fafc" />
          <rect x="100" y="152" width="26" height="4" fill="#f8fafc" />
        </g>
        <ellipse cx="70" cy="166" rx="62" ry="5" fill="#f8fafc" opacity="0.85" />
      </svg>

      <div className="xmas-greeting">🎅 Merry Christmas 🎁</div>
    </div>
  );
}
