"use client";

import { useEffect, useState } from "react";

// Temporary Christmas falling snow (owner 2026-12-23), after the
// FreeFrontend "CSS Snowfall Effect with Sass Generator"
// (freefrontend.com/css-snow-effects): flakes in three sizes combining a
// fall animation (chaotic vw drift + rotation) with a flicker opacity
// animation. Their generator makes 350 flakes; kept moderate here — 44
// total, 30 on phones (CSS hides the rest) — so the dashboard never
// looks crowded. Active Dec 20-26 local time only; outside that window
// (or with prefers-reduced-motion) nothing renders and the original
// theme is exactly as before.
const FLAKES = Array.from({ length: 44 }, (_, i) => {
  // Deterministic pseudo-random spread (stable across renders/SSR).
  const rand = (seed) => {
    const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  // Three sizes like the Sass generator: small far, medium, large near.
  const tier = i % 11 < 5 ? 0 : i % 11 < 9 ? 1 : 2;
  return {
    left: `${(rand(i + 1) * 100).toFixed(2)}%`,
    size: [2 + rand(i + 40) * 1.2, 3.2 + rand(i + 40) * 1.6, 5 + rand(i + 40) * 2.2][tier],
    opacity: [0.35 + rand(i + 80) * 0.2, 0.55 + rand(i + 80) * 0.25, 0.75 + rand(i + 80) * 0.25][tier],
    duration: [24 + rand(i + 120) * 10, 17 + rand(i + 120) * 7, 12 + rand(i + 120) * 5][tier],
    delay: -(rand(i + 160) * 34),
    flicker: 1.6 + rand(i + 200) * 2.4,
    drift: `${((rand(i + 240) - 0.5) * 9).toFixed(2)}vw`,
    spin: `${Math.round((rand(i + 280) - 0.5) * 540)}deg`,
    blur: tier === 0 ? 0.6 : tier === 2 ? 0.35 : 0,
  };
});

export default function ChristmasSnow() {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const now = new Date();
    const inWindow = now.getMonth() === 11 && now.getDate() >= 20 && now.getDate() <= 26;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setActive(inWindow && !reduced);
  }, []);
  if (!active) return null;
  return (
    <div aria-hidden="true" className="christmas-snow">
      {FLAKES.map((f, i) => (
        <span
          key={i}
          className="christmas-flake"
          style={{
            left: f.left,
            width: f.size,
            height: f.size,
            opacity: f.opacity,
            animationDuration: `${f.duration}s`,
            animationDelay: `${f.delay}s`,
            "--snow-drift": f.drift,
            "--snow-spin": f.spin,
          }}
        >
          <span
            style={{
              animationDuration: `${f.flicker}s`,
              filter: f.blur ? `blur(${f.blur}px)` : undefined,
            }}
          />
        </span>
      ))}
    </div>
  );
}
