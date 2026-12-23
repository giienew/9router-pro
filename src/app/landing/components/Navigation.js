"use client";
import { useState } from "react";
import { GITHUB_CONFIG } from "@/shared/constants/config";

export default function Navigation() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <nav className="fixed top-0 z-50 w-full bg-[#181411]/80 backdrop-blur-md border-b border-[#3a2f27]">
      <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
        {/* Logo */}
        <a
          href="/landing"
          className="flex items-center gap-3 rounded-lg"
          aria-label="9Router Pro home"
        >
          <span className="xmas-logo"><img src="/logo-pro-v4.png" alt="" width={40} height={40} className="size-10 rounded" /></span>
          <span className="text-white text-xl font-bold tracking-tight">9Router Pro</span>
        </a>

        {/* Desktop menu */}
        <div className="hidden md:flex items-center gap-8">
          <a className="text-gray-300 hover:text-white text-sm font-medium transition-colors" href="#features">Features</a>
          <a className="text-gray-300 hover:text-white text-sm font-medium transition-colors" href="#how-it-works">How it Works</a>
          <a className="text-gray-300 hover:text-white text-sm font-medium transition-colors" href={`${GITHUB_CONFIG.repoUrl}#readme`} target="_blank" rel="noopener noreferrer">Docs</a>
          <a className="text-gray-300 hover:text-white text-sm font-medium transition-colors flex items-center gap-1" href={GITHUB_CONFIG.repoUrl} target="_blank" rel="noopener noreferrer">
            GitHub <span aria-hidden="true" className="material-symbols-outlined text-[14px]">open_in_new</span>
          </a>
        </div>

        {/* CTA + Mobile menu */}
        <div className="flex items-center gap-4">
          <a
            href="/dashboard"
            className="hidden sm:flex h-9 items-center justify-center rounded-lg px-4 bg-[#f97815] hover:bg-[#e0650a] transition-colors text-[#181411] text-sm font-bold shadow-[0_6px_16px_rgba(0,0,0,0.35)]"
          >
            Get Started
          </a>
          <button
            type="button"
            className="md:hidden text-white size-11 grid place-items-center rounded-lg"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-menu"
          >
            <span aria-hidden="true" className="material-symbols-outlined">{mobileMenuOpen ? "close" : "menu"}</span>
          </button>
        </div>
      </div>

      {/* Mobile menu dropdown */}
      {mobileMenuOpen && (
        <div id="mobile-menu" className="md:hidden border-t border-[#3a2f27] bg-[#181411]/95 backdrop-blur-md">
          <div className="flex flex-col gap-1 p-4">
            <a className="text-gray-300 hover:text-white text-sm font-medium transition-colors rounded-lg px-2 py-3" href="#features" onClick={() => setMobileMenuOpen(false)}>Features</a>
            <a className="text-gray-300 hover:text-white text-sm font-medium transition-colors rounded-lg px-2 py-3" href="#how-it-works" onClick={() => setMobileMenuOpen(false)}>How it Works</a>
            <a className="text-gray-300 hover:text-white text-sm font-medium transition-colors rounded-lg px-2 py-3" href={`${GITHUB_CONFIG.repoUrl}#readme`} target="_blank" rel="noopener noreferrer">Docs</a>
            <a className="text-gray-300 hover:text-white text-sm font-medium transition-colors rounded-lg px-2 py-3" href={GITHUB_CONFIG.repoUrl} target="_blank" rel="noopener noreferrer">GitHub</a>
            <a
              href="/dashboard"
              className="h-11 rounded-lg bg-[#f97815] hover:bg-[#e0650a] transition-colors text-[#181411] text-sm font-bold flex items-center justify-center"
            >
              Get Started
            </a>
          </div>
        </div>
      )}
    </nav>
  );
}

