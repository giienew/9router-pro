"use client";
// 9Router Pro — TEMPORARY Christmas theme, festive edition (owner order
// 2026-12-23: full Natal, meriah; visible snowfall but not crowded; no
// white band along the bottom). Active only 20–26 Dec local time; auto-off
// after Christmas. Pure decoration: pointer-events none, respects
// prefers-reduced-motion, no layout impact.
import { useEffect, useState } from "react";

function isChristmasSeason(d = new Date()) {
  return d.getMonth() === 11 && d.getDate() >= 20 && d.getDate() <= 26;
}

// Deterministic pseudo-random so SSR/CSR markup matches.
function rand(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// Visible snowfall, moderate count — meriah, not a blizzard.
const FLAKES = Array.from({ length: 44 }, (_, i) => ({
  left: rand(i + 1) * 100,
  size: 2.5 + rand(i + 101) * 3.5,
  delay: -rand(i + 201) * 20,
  duration: 10 + rand(i + 301) * 10,
  drift: (rand(i + 401) - 0.5) * 70,
  opacity: 0.4 + rand(i + 501) * 0.5,
}));

// Coloured garland bulbs on sagging swags.
const BULB_COLORS = ["#e5484d", "#f5c04e", "#3fae6a", "#4e9be5", "#f3ead8"];
const DOTS = Array.from({ length: 36 }, (_, i) => ({
  delay: (i % 6) * 0.45,
  sag: Math.abs(Math.sin((i / 35) * Math.PI * 4)) * 13,
  color: BULB_COLORS[i % BULB_COLORS.length],
}));

// Hanging baubles (idea: CodeMyUI Christmas tag — bauble / lights /
// snowman / tree snippets), swinging gently from the garland.
const BAUBLES = [
  { left: 30, len: 52, size: 22, color: "#e5484d", delay: 0 },
  { left: 41, len: 34, size: 16, color: "#f5c04e", delay: 0.7 },
  { left: 80, len: 40, size: 18, color: "#3fae6a", delay: 0.4 },
  { left: 91, len: 58, size: 24, color: "#4e9be5", delay: 1.1 },
  { left: 68, len: 28, size: 14, color: "#e5484d", delay: 1.5 },
  { left: 56, len: 26, size: 14, color: "#3fae6a", delay: 1.9 },
];

// Twinkling gold stars in the upper sky.
const STARS = Array.from({ length: 18 }, (_, i) => ({
  left: rand(i + 601) * 100,
  top: 4 + rand(i + 701) * 34,
  size: 2 + rand(i + 801) * 2.5,
  delay: rand(i + 901) * 3,
}));

export default function ChristmasTheme() {
  const [on, setOn] = useState(false);

  useEffect(() => {
    const active = isChristmasSeason();
    setOn(active);
    document.documentElement.classList.toggle("xmas", active);
    if (!active) return;
    const icon = document.querySelector('link[rel="icon"]');
    const prevIcon = icon?.getAttribute("href");
    if (icon) icon.setAttribute("href", "/favicon-xmas.svg");
    return () => {
      document.documentElement.classList.remove("xmas");
      if (icon && prevIcon) icon.setAttribute("href", prevIcon);
    };
  }, []);

  if (!on) return null;

  return (
    <div className="xmas-overlay" aria-hidden="true">
      {/* Garland of coloured bulbs */}
      <div className="xmas-garland">
        {DOTS.map((d, i) => (
          <span
            key={i}
            className="xmas-dot"
            style={{
              animationDelay: `${d.delay}s`,
              transform: `translateY(${d.sag}px)`,
              background: d.color,
              boxShadow: `0 0 7px ${d.color}66`,
            }}
          />
        ))}
      </div>

      {/* Hanging baubles */}
      {BAUBLES.map((b, i) => (
        <span
          key={`bauble-${i}`}
          className="xmas-bauble"
          style={{ left: `${b.left}%`, animationDelay: `${b.delay}s` }}
        >
          <span className="xmas-bauble-string" style={{ height: b.len }} />
          <span
            className="xmas-bauble-ball"
            style={{ width: b.size, height: b.size, background: `radial-gradient(circle at 32% 30%, #ffffffcc, ${b.color} 55%)` }}
          />
        </span>
      ))}

      {/* Twinkling stars */}
      {STARS.map((s, i) => (
        <span
          key={`star-${i}`}
          className="xmas-star"
          style={{
            left: `${s.left}%`,
            top: `${s.top}%`,
            width: s.size,
            height: s.size,
            animationDelay: `${s.delay}s`,
          }}
        />
      ))}

      {/* Santa Claus sleigh — coloured, slow traverse across the top */}
      <svg className="xmas-sleigh" viewBox="0 0 240 82">
        <circle cx="124" cy="8" r="1.4" fill="#f5c04e" opacity=".9" />
        <circle cx="148" cy="15" r="1.1" fill="#f5c04e" opacity=".7" />
        <circle cx="102" cy="13" r="1.1" fill="#f5c04e" opacity=".7" />
        <g fill="none" stroke="#c9a45c" strokeWidth="1.3" strokeLinecap="round">
          <path d="M74 32 Q118 18 196 26" opacity=".8" />
          <path d="M74 37 Q122 32 194 33" opacity=".55" />
        </g>
        {/* sack + gift */}
        <path d="M34 45 q-10-19 6-24 q14 1 12 24 z" fill="#256b46" />
        <path d="M82 41 v-10 h12 v10 z M86 31 h4 v10 h-4 z" fill="#e5484d" />
        {/* Santa */}
        <path d="M50 46 q1-17 12-17 q12 0 14 17 z" fill="#c92a30" />
        <circle cx="60" cy="22" r="6.5" fill="#f2c49b" />
        <path d="M54 27 q6 7 12 0 q-1 8-6 8 q-5 0-6-8z" fill="#f7f3ea" />
        <path d="M53 19 q6-12 19-8 q-10 1-12 8 z" fill="#c92a30" />
        <rect x="52" y="17.5" width="16" height="3.6" rx="1.8" fill="#f7f3ea" />
        <circle cx="72" cy="12" r="2.6" fill="#f7f3ea" />
        {/* sleigh body + runner */}
        <path d="M28 38 q38 17 74 3 l-8 14 q-32 9-58-4 z" fill="#a31f27" />
        <path d="M28 38 q38 17 74 3 l-2 4 q-34 12-70-3z" fill="#f5c04e" opacity=".85" />
        <g fill="none" stroke="#c9a45c" strokeWidth="2.4" strokeLinecap="round">
          <path d="M28 38 q-12-1-11-12 q1-9 11-8" />
          <path d="M16 66 q50 9 94-2 q12-2 10-12" />
          <path d="M38 56 l-6 9 M80 56 l6 7" strokeWidth="2" />
        </g>
        {/* reindeer */}
        <path d="M148 36 q6-10 24-11 q16-1 26 4 l10-13 q2-3 6-2 l14 5 q3 1 1 4 l-8 6 q-4 2-9 1 l-6 10 q-3 7-14 9 q-24 4-38-3 q-8-4-6-10 z" fill="#8a5a3b" />
        <path d="M149 35 l-11-7 3 12 z" fill="#75502f" />
        <circle cx="226" cy="21" r="2.6" fill="#e5484d" />
        <g fill="none" stroke="#8a5a3b" strokeWidth="4" strokeLinecap="round">
          <path d="M196 47 q11 8 22 8" />
          <path d="M190 49 q4 11-3 19" />
          <path d="M158 48 q-11 7-22 5" />
          <path d="M163 50 q-4 11-13 16" />
        </g>
        <g fill="none" stroke="#c9a45c" strokeWidth="2" strokeLinecap="round">
          <path d="M212 16 q2-11 11-15 M216 9 q7-3 11 0 M213 13 q0-8-6-12" />
        </g>
      </svg>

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

      {/* Snowman with Santa hat, bottom-left, on a small snow mound */}
      <svg className="xmas-snowman" viewBox="0 0 100 130">
        <ellipse cx="50" cy="123" rx="46" ry="7" fill="#eef0e6" opacity=".92" />
        <g stroke="#7a5230" strokeWidth="3" strokeLinecap="round">
          <path d="M26 88 L8 74 M13 78 l-5-7" fill="none" />
          <path d="M74 88 L92 72 M87 77 l6-6" fill="none" />
        </g>
        <circle cx="50" cy="94" r="29" fill="#f7f5ee" />
        <circle cx="50" cy="50" r="21" fill="#fbf9f2" />
        <circle cx="50" cy="88" r="2.4" fill="#333" />
        <circle cx="50" cy="99" r="2.4" fill="#333" />
        <circle cx="50" cy="110" r="2.4" fill="#333" />
        {/* scarf */}
        <path d="M31 64 q19 9 38 0 l-2 8 q-17 7-34 0z" fill="#c92a30" />
        <path d="M60 70 l4 20 h-9 l-3-18z" fill="#c92a30" />
        <path d="M56 84 h9 M57 89 h8" stroke="#f5c04e" strokeWidth="2.4" />
        {/* face */}
        <circle cx="43" cy="47" r="2.2" fill="#333" />
        <circle cx="57" cy="47" r="2.2" fill="#333" />
        <path d="M50 50 L66 54 L50 57z" fill="#e07b2a" />
        <circle cx="42" cy="58" r="1.4" fill="#555" />
        <circle cx="50" cy="60" r="1.4" fill="#555" />
        <circle cx="58" cy="58" r="1.4" fill="#555" />
        <circle cx="37" cy="54" r="3.4" fill="#f2a7a7" opacity=".65" />
        {/* Santa hat */}
        <path d="M31 40 q4-22 24-24 q14 0 20 10 q-16-6-28-2 q-11 4-16 16z" fill="#c92a30" />
        <rect x="29" y="37" width="42" height="8" rx="4" fill="#f7f3ea" />
        <circle cx="76" cy="27" r="5.5" fill="#f7f3ea" />
      </svg>

      {/* Decorated Christmas tree + gifts, bottom-right, on a small mound */}
      <svg className="xmas-tree" viewBox="0 0 120 150">
        <ellipse cx="60" cy="143" rx="57" ry="7" fill="#eef0e6" opacity=".92" />
        <rect x="54" y="116" width="12" height="16" rx="2" fill="#7a5230" />
        <path d="M60 22 L84 58 H36Z" fill="#256b46" />
        <path d="M60 42 L94 90 H26Z" fill="#1f5c3d" />
        <path d="M60 66 L104 120 H16Z" fill="#1a4f34" />
        <path d="M60 4 l3.4 7 7.6 1-5.5 5.3 1.3 7.6L60 21.3l-6.8 3.6 1.3-7.6L49 12l7.6-1z" fill="#f5c04e" />
        <g fill="none" stroke="#f5c04e" strokeWidth="2" strokeLinecap="round" opacity=".9">
          <path d="M44 50 q16 8 32 0" />
          <path d="M36 78 q24 11 48 0" />
          <path d="M27 106 q33 14 66 0" />
        </g>
        <circle cx="60" cy="40" r="3.4" fill="#e5484d" />
        <circle cx="48" cy="58" r="3.2" fill="#f5c04e" />
        <circle cx="72" cy="60" r="3.2" fill="#4e9be5" />
        <circle cx="42" cy="84" r="3.6" fill="#4e9be5" />
        <circle cx="62" cy="80" r="3.6" fill="#e5484d" />
        <circle cx="80" cy="88" r="3.4" fill="#f5c04e" />
        <circle cx="36" cy="108" r="3.8" fill="#e5484d" />
        <circle cx="58" cy="104" r="3.8" fill="#f3ead8" />
        <circle cx="82" cy="110" r="3.8" fill="#3fae6a" />
        {/* gifts */}
        <g>
          <rect x="6" y="124" width="27" height="19" rx="2" fill="#c92a30" />
          <path d="M19.5 124 v19 M6 133.5 h27" stroke="#f5c04e" strokeWidth="3" />
          <rect x="87" y="126" width="28" height="17" rx="2" fill="#256b46" />
          <path d="M101 126 v17 M87 134.5 h28" stroke="#e5484d" strokeWidth="3" />
          <rect x="46" y="130" width="24" height="14" rx="2" fill="#f5c04e" />
          <path d="M58 130 v14" stroke="#c92a30" strokeWidth="3" />
        </g>
      </svg>
    </div>
  );
}
