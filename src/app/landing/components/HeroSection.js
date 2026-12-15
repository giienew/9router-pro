"use client";
import { APP_CONFIG, GITHUB_CONFIG } from "@/shared/constants/config";

export default function HeroSection() {
  return (
    <section className="relative pt-28 md:pt-32 pb-16 md:pb-20 px-6 md:min-h-[80vh] flex flex-col items-center justify-center overflow-hidden">
      {/* Glow effect */}
      <div aria-hidden="true" className="absolute top-0 left-1/2 -translate-x-1/2 w-[min(900px,92vw)] h-[420px] bg-[#f97815]/6 rounded-full blur-[100px] pointer-events-none"></div>
      
      <div className="relative z-10 max-w-4xl w-full text-center flex flex-col items-center gap-8">
        {/* Version badge */}
        <div className="inline-flex items-center gap-2 rounded-full border border-[#3a2f27] bg-[#23180f]/50 px-3 py-1 text-xs font-medium text-[#f97815]">
          <span aria-hidden="true" className="flex h-2 w-2 rounded-full bg-[#f97815] animate-pulse motion-reduce:animate-none"></span>
          v{APP_CONFIG.version} is now live
        </div>

        {/* Main heading */}
        <h1 className="text-4xl sm:text-5xl md:text-7xl font-black leading-[1.1] tracking-tight text-balance">
          One Endpoint for <br/>
          <span className="text-[#e56a4a]">All AI Providers</span>
        </h1>

        {/* Description */}
        <p className="text-lg md:text-xl text-gray-400 max-w-2xl mx-auto font-light">
          One OpenAI-compatible endpoint with a web dashboard, model combos, and automatic fallback. Works seamlessly with Claude Code, OpenAI Codex, Cline, RooCode, and other CLI tools.
        </p>

        {/* CTA Buttons */}
        <div className="flex flex-wrap items-center justify-center gap-4 w-full">
          <a href="/dashboard" className="h-12 px-8 w-full sm:w-auto justify-center rounded-lg bg-[#f97815] hover:bg-[#e0650a] text-[#181411] text-base font-bold transition-colors shadow-[0_8px_24px_rgba(0,0,0,0.35)] flex items-center gap-2">
            <span aria-hidden="true" className="material-symbols-outlined">rocket_launch</span>
            Get Started
          </a>
          <a 
            href={GITHUB_CONFIG.repoUrl}
            target="_blank" 
            rel="noopener noreferrer"
            className="h-12 px-8 w-full sm:w-auto justify-center rounded-lg border border-[#3a2f27] bg-[#23180f] hover:bg-[#3a2f27] text-white text-base font-bold transition-colors flex items-center gap-2"
          >
            <span aria-hidden="true" className="material-symbols-outlined">code</span>
            View on GitHub
          </a>
        </div>
      </div>
    </section>
  );
}

