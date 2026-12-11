"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { THEME_CONFIG } from "@/shared/constants/config";

// 9Router Pro themes (owner order 2026-12-11): dark + light, dark is the
// default so existing users see zero change. Light mirrors the dark
// floating-neumorphism language (globals.css html:not(.dark) block).
// The choice persists in localStorage; layout.js applies it before first
// paint so a reload never flashes the other mode.
const VALID_THEMES = ["dark", "light"];

// Legacy values ("system" from the ori era, anything unknown) land on dark.
export function normalizeTheme(theme) {
  return VALID_THEMES.includes(theme) ? theme : "dark";
}

const useThemeStore = create(
  persist(
    (set, get) => ({
      theme: "dark",

      setTheme: (theme) => {
        const next = normalizeTheme(theme);
        set({ theme: next });
        applyTheme(next);
      },

      toggleTheme: () => {
        const next = get().theme === "light" ? "dark" : "light";
        set({ theme: next });
        applyTheme(next);
      },

      initTheme: () => {
        const theme = normalizeTheme(get().theme);
        if (theme !== get().theme) set({ theme });
        applyTheme(theme);
      },
    }),
    {
      name: THEME_CONFIG.storageKey,
      partialize: (state) => ({ theme: state.theme }),
    }
  )
);

function applyTheme(theme) {
  if (typeof window === "undefined") return;
  document.documentElement.classList.toggle("dark", theme !== "light");
}

export default useThemeStore;
