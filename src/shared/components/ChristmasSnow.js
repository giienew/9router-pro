"use client";

import { useEffect, useState } from "react";

// Temporary Christmas falling snow (owner 2026-12-23), adapted from the
// two-layer falling-flakes technique in CodePen chilliconcode/rWpvOe
// ("Animated CSS Christmas Snowglobe"): a slow far layer and a faster
// near layer drifting down. Kept moderate — 34 flakes total — so the
// dashboard never looks crowded. Active Dec 20-26 local time only;
// outside that window (or with prefers-reduced-motion) nothing renders
// and the original theme is exactly as before.
const FLAKES = Array.from({ length: 34 }, (_, i) => {
  // Deterministic pseudo-random spread (stable across renders/SSR).
  const rand = (seed) => {
    const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const near = i >= 20;
  return {
    left: `${(rand(i + 1) * 100).toFixed(2)}%`,
    size: near ? 3 + rand(i + 40) * 2 : 2 + rand(i + 40) * 1.5,
    opacity: near ? 0.55 + rand(i + 80) * 0.3 : 0.3 + rand(i + 80) * 0.25,
    duration: near ? 13 + rand(i + 120) * 6 : 22 + rand(i + 120) * 10,
    delay: -(rand(i + 160) * 30),
    sway: 2.6 + rand(i + 200) * 2.2,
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
          }}
        >
          <span style={{ animationDuration: `${f.sway}s` }} />
        </span>
      ))}
    </div>
  );
}
