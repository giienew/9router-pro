"use client";
// 9Router Pro — TEMPORARY Christmas theme, refined edition (owner order
// 2026-12-23: premium, elegant, not tacky). Active only 20–26 Dec local
// time; auto-off after Christmas. Pure decoration: pointer-events none,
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

// Sparse, fine snow — no glow, slow fall.
const FLAKES = Array.from({ length: 26 }, (_, i) => ({
  left: rand(i + 1) * 100,
  size: 2 + rand(i + 101) * 2.5,
  delay: -rand(i + 201) * 24,
  duration: 14 + rand(i + 301) * 12,
  drift: (rand(i + 401) - 0.5) * 40,
  opacity: 0.14 + rand(i + 501) * 0.3,
}));

// Warm champagne dots on a hairline — no rainbow, no halo.
const DOTS = Array.from({ length: 28 }, (_, i) => ({
  delay: (i % 7) * 0.6,
  sag: Math.sin((i / 27) * Math.PI * 5) * 3,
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
      {/* Hairline garland with warm gold dots */}
      <div className="xmas-garland">
        {DOTS.map((d, i) => (
          <span
            key={i}
            className="xmas-dot"
            style={{ animationDelay: `${d.delay}s`, transform: `translateY(${d.sag}px)` }}
          />
        ))}
      </div>

      {/* Santa's sleigh — fine gold line art, slow traverse */}
      <svg className="xmas-sleigh" viewBox="0 0 240 82" fill="currentColor">
        {/* stars */}
        <circle cx="124" cy="8" r="1.1" opacity=".7" />
        <circle cx="148" cy="15" r=".9" opacity=".5" />
        <circle cx="102" cy="13" r=".9" opacity=".5" />
        {/* reins */}
        <g fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
          <path d="M74 32 Q118 18 196 26" opacity=".65" />
          <path d="M74 37 Q122 32 194 33" opacity=".45" />
        </g>
        {/* sack + gift */}
        <path d="M34 45 q-10-19 6-24 q14 1 12 24 z" />
        <path d="M82 41 v-10 h12 v10 z M86 31 h4 v10 h-4 z" opacity=".9" />
        {/* Santa */}
        <circle cx="60" cy="22" r="6.5" />
        <path d="M53 19 q6-12 19-8 q-10 1-12 8 z" />
        <circle cx="72" cy="12" r="2.4" />
        <path d="M50 46 q1-17 12-17 q12 0 14 17 z" />
        {/* sleigh body + runner */}
        <path d="M28 38 q38 17 74 3 l-8 14 q-32 9-58-4 z" />
        <g fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
          <path d="M28 38 q-12-1-11-12 q1-9 11-8" />
          <path d="M16 66 q50 9 94-2 q12-2 10-12" />
          <path d="M38 56 l-6 9 M80 56 l6 7" strokeWidth="2" />
        </g>
        {/* reindeer silhouette */}
        <path d="M148 36 q6-10 24-11 q16-1 26 4 l10-13 q2-3 6-2 l14 5 q3 1 1 4 l-8 6 q-4 2-9 1 l-6 10 q-3 7-14 9 q-24 4-38-3 q-8-4-6-10 z" />
        <path d="M149 35 l-11-7 3 12 z" />
        <g fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
          <path d="M196 47 q11 8 22 8" />
          <path d="M190 49 q4 11-3 19" />
          <path d="M158 48 q-11 7-22 5" />
          <path d="M163 50 q-4 11-13 16" />
        </g>
        <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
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

      {/* Snow piles — soft ivory drifts along the bottom edge, fuller at
          the corners, barely a whisper in the centre. Static, no glow. */}
      <svg className="xmas-snow-pile" viewBox="0 0 1440 120" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="xmas-snow-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fdfcf8" />
            <stop offset="100%" stopColor="#e9e7db" />
          </linearGradient>
        </defs>
        <path className="xmas-snow-back" d="M0 120 L0 58 C140 38 260 66 420 84 C580 100 860 100 1020 84 C1180 66 1300 38 1440 54 L1440 120 Z" />
        <path className="xmas-snow-mid" d="M0 120 L0 78 C180 58 340 88 560 102 C760 112 980 104 1160 88 C1290 76 1370 64 1440 72 L1440 120 Z" />
        <path className="xmas-snow-front" fill="url(#xmas-snow-grad)" d="M0 120 L0 96 C200 82 420 106 720 110 C1020 106 1240 82 1440 92 L1440 120 Z" />
        <g fill="#c9a45c">
          <circle cx="150" cy="94" r="1.6" opacity=".55" />
          <circle cx="330" cy="100" r="1.2" opacity=".4" />
          <circle cx="1120" cy="98" r="1.2" opacity=".4" />
          <circle cx="1300" cy="90" r="1.6" opacity=".55" />
        </g>
      </svg>

      {/* Fine line tree + gift, bottom-right, planted in the drift */}
      <svg className="xmas-tree" viewBox="0 0 80 104" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M40 6 l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7z" fill="currentColor" stroke="none" opacity=".9" />
        <path d="M40 20 L56 44 H47 L62 66 H50 L66 86 H14 L30 66 H18 L33 44 H24 Z" />
        <path d="M40 86 v8 M30 98 h20" />
        <circle cx="40" cy="38" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="33" cy="58" r="1.6" fill="currentColor" stroke="none" opacity=".75" />
        <circle cx="48" cy="60" r="1.6" fill="currentColor" stroke="none" opacity=".75" />
        <circle cx="40" cy="76" r="1.6" fill="currentColor" stroke="none" opacity=".6" />
        <path d="M58 98 v-11 h14 v11 M65 87 v11 M58 92.5 h14" opacity=".85" />
      </svg>
    </div>
  );
}
