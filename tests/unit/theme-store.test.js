// Theme mode (owner order 2026-12-11): dark default + light opt-in.
// Store logic only — the visual mirror lives in globals.css and is
// verified by screenshot, not here.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

function installDom(persisted) {
  const classes = new Set();
  const store = new Map();
  if (persisted !== undefined) store.set("theme", persisted);
  globalThis.window = globalThis;
  globalThis.document = {
    documentElement: {
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, force) => {
          if (force === undefined) {
            classes.has(c) ? classes.delete(c) : classes.add(c);
          } else if (force) {
            classes.add(c);
          } else {
            classes.delete(c);
          }
        },
        contains: (c) => classes.has(c),
      },
    },
  };
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  return { classes, store };
}

async function loadStore(persisted) {
  const dom = installDom(persisted);
  vi.resetModules();
  const mod = await import("../../src/store/themeStore.js");
  return { useThemeStore: mod.default, normalizeTheme: mod.normalizeTheme, ...dom };
}

describe("themeStore — dark default + light opt-in", () => {
  afterEach(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.localStorage;
  });

  it("defaults to dark with nothing persisted", async () => {
    const { useThemeStore, classes } = await loadStore(undefined);
    expect(useThemeStore.getState().theme).toBe("dark");
    useThemeStore.getState().initTheme();
    expect(classes.has("dark")).toBe(true);
  });

  it("toggle flips dark -> light -> dark and toggles the class", async () => {
    const { useThemeStore, classes } = await loadStore(undefined);
    useThemeStore.getState().initTheme();
    expect(classes.has("dark")).toBe(true);

    useThemeStore.getState().toggleTheme();
    expect(useThemeStore.getState().theme).toBe("light");
    expect(classes.has("dark")).toBe(false);

    useThemeStore.getState().toggleTheme();
    expect(useThemeStore.getState().theme).toBe("dark");
    expect(classes.has("dark")).toBe(true);
  });

  it("setTheme validates: only dark/light stick", async () => {
    const { useThemeStore, classes, normalizeTheme } = await loadStore(undefined);
    useThemeStore.getState().setTheme("light");
    expect(useThemeStore.getState().theme).toBe("light");
    expect(classes.has("dark")).toBe(false);

    useThemeStore.getState().setTheme("system");
    expect(useThemeStore.getState().theme).toBe("dark");
    expect(classes.has("dark")).toBe(true);

    useThemeStore.getState().setTheme("bogus");
    expect(useThemeStore.getState().theme).toBe("dark");

    expect(normalizeTheme("light")).toBe("light");
    expect(normalizeTheme("dark")).toBe("dark");
    expect(normalizeTheme("system")).toBe("dark");
    expect(normalizeTheme(undefined)).toBe("dark");
  });

  it("persisted light is respected on init", async () => {
    const persisted = JSON.stringify({ state: { theme: "light" }, version: 0 });
    const { useThemeStore, classes } = await loadStore(persisted);
    useThemeStore.getState().initTheme();
    expect(useThemeStore.getState().theme).toBe("light");
    expect(classes.has("dark")).toBe(false);
  });

  it("legacy persisted system maps to dark on init", async () => {
    const persisted = JSON.stringify({ state: { theme: "system" }, version: 0 });
    const { useThemeStore, classes } = await loadStore(persisted);
    useThemeStore.getState().initTheme();
    expect(useThemeStore.getState().theme).toBe("dark");
    expect(classes.has("dark")).toBe(true);
  });

  it("persists theme only", async () => {
    const { useThemeStore, store } = await loadStore(undefined);
    useThemeStore.getState().setTheme("light");
    const saved = JSON.parse(store.get("theme"));
    expect(saved.state).toEqual({ theme: "light" });
  });
});
