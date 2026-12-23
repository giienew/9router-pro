"use client";

// Temporary Christmas snow piles on the navbar (owner 2026-12-23).
// Three volumetric (3D-shaded) drifts resting ON the navbar top edge —
// left, centre, right — like snow settled on a Christmas button: bright
// crest highlight, blue-grey shaded belly, soft contact shadow where the
// pile meets the pill, and a few sparkles. Rendered only Dec 20-26
// (Header.js gates it); the original theme is untouched otherwise.

function SnowPile({ className = "", flip = false }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 132 34"
      className={className}
      style={flip ? { transform: "scaleX(-1)" } : undefined}
      fill="none"
    >
      <defs>
        <linearGradient id="navbar-snow-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="42%" stopColor="#f2f7ff" />
          <stop offset="78%" stopColor="#d7e5fa" />
          <stop offset="100%" stopColor="#aec6ea" />
        </linearGradient>
        <radialGradient id="navbar-snow-crest" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <filter id="navbar-snow-soft" x="-20%" y="-60%" width="140%" height="220%">
          <feGaussianBlur stdDeviation="2.2" />
        </filter>
      </defs>

      {/* Contact shadow on the navbar surface */}
      <ellipse cx="66" cy="29.5" rx="58" ry="4.2" fill="rgba(10,18,38,0.42)" filter="url(#navbar-snow-soft)" />

      {/* Drift body: irregular mounds, wavy settled base overlapping the edge */}
      <path
        d="M4 27
           C2 21 8 18.5 14 19.5
           C16 13 24 10.5 30 13.5
           C34 6.5 44 4 51 8
           C57 2.8 68 2.8 74 7.5
           C82 4.5 92 7 95 12.5
           C103 10 112 13 114 18
           C121 17.5 128 20.5 128 25
           C128 28.5 122 29.5 116 28.6
           C110 30.4 102 29.8 97 28.4
           C91 30.6 82 30.4 76 28.8
           C69 30.8 60 30.6 54 29
           C47 30.8 38 30.6 32 29
           C25 30.6 16 30.2 11 28.8
           C6.5 29.4 4.4 29 4 27 Z"
        fill="url(#navbar-snow-body)"
        stroke="rgba(139,171,221,0.55)"
        strokeWidth="0.8"
      />

      {/* Shaded belly creases between mounds */}
      <path d="M31 14.5 C33 18 33 21 31.5 24" stroke="rgba(148,180,226,0.5)" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M75 9 C77 13 77 17 75.5 21" stroke="rgba(148,180,226,0.45)" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M101 14 C103 17.5 103 20.5 101.5 23.5" stroke="rgba(148,180,226,0.4)" strokeWidth="1.4" strokeLinecap="round" />

      {/* Crest highlights */}
      <ellipse cx="48" cy="8.5" rx="17" ry="4.6" fill="url(#navbar-snow-crest)" />
      <ellipse cx="70" cy="6.8" rx="13" ry="3.8" fill="url(#navbar-snow-crest)" />
      <ellipse cx="25" cy="14.5" rx="9" ry="3" fill="url(#navbar-snow-crest)" opacity="0.8" />
      <ellipse cx="104" cy="15" rx="9" ry="3" fill="url(#navbar-snow-crest)" opacity="0.75" />

      {/* Sparkles */}
      <path d="M58 5.2 l1.1 2.6 2.6 1.1 -2.6 1.1 -1.1 2.6 -1.1 -2.6 -2.6 -1.1 2.6 -1.1 Z" fill="#ffffff" opacity="0.95" />
      <path d="M88 10.4 l0.8 1.9 1.9 0.8 -1.9 0.8 -0.8 1.9 -0.8 -1.9 -1.9 -0.8 1.9 -0.8 Z" fill="#ffffff" opacity="0.85" />
      <circle cx="38" cy="11" r="1.15" fill="#ffffff" opacity="0.9" />
      <circle cx="112" cy="19" r="1" fill="#ffffff" opacity="0.8" />
    </svg>
  );
}

export default function NavbarSnow() {
  return (
    <div aria-hidden="true" className="navbar-snow-piles">
      <SnowPile className="navbar-snow-pile navbar-snow-pile-left" />
      <SnowPile className="navbar-snow-pile navbar-snow-pile-centre" />
      <SnowPile className="navbar-snow-pile navbar-snow-pile-right" flip />
    </div>
  );
}
