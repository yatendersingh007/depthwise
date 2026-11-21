import { useSyncExternalStore } from "react";
import { THEME_COLORS, THEME_KEY, applyThemeColor } from "./themeBoot";

export type ThemeName = "dark" | "light";

/**
 * Colors for canvas-drawn UI (Lightweight Charts, drawing labels). The values
 * come from the `--chart-*` tokens in globals.css, so CSS stays the single
 * source of truth; canvases simply cannot read CSS variables themselves.
 */
export interface ChartPalette {
  bg: string;
  text: string;
  grid: string;
  border: string;
  separatorHover: string;
  crosshair: string;
  crosshairLabel: string;
  up: string;
  down: string;
  upVol: string;
  downVol: string;
  line: string;
  areaTop: string;
  areaBottom: string;
  alert: string;
  muted: string;
  /** Text drawn on top of a colored chip (order-line labels, measure boxes). */
  onColor: string;
  fontFamily: string;
}

const TOKENS: Record<Exclude<keyof ChartPalette, "fontFamily">, string> = {
  bg: "--chart-bg",
  text: "--chart-text",
  grid: "--chart-grid",
  border: "--chart-border",
  separatorHover: "--chart-separator-hover",
  crosshair: "--chart-crosshair",
  crosshairLabel: "--chart-crosshair-label",
  up: "--chart-up",
  down: "--chart-down",
  upVol: "--chart-up-vol",
  downVol: "--chart-down-vol",
  line: "--chart-line",
  areaTop: "--chart-area-top",
  areaBottom: "--chart-area-bottom",
  alert: "--warn",
  muted: "--text-3",
  onColor: "--on-color",
};

/** Used before the stylesheet is readable (never on screen in practice). */
const FALLBACK: ChartPalette = {
  bg: "#0a0e18",
  text: "#8d96ad",
  grid: "#141a29",
  border: "#1e2638",
  separatorHover: "#2a3550",
  crosshair: "#5d6884",
  crosshairLabel: "#273149",
  up: "#2ecc8f",
  down: "#f6465d",
  upVol: "rgba(46,204,143,0.32)",
  downVol: "rgba(246,70,93,0.32)",
  line: "#5b9dff",
  areaTop: "rgba(91,157,255,0.28)",
  areaBottom: "rgba(91,157,255,0.02)",
  alert: "#f7b955",
  muted: "#5d6884",
  onColor: "#ffffff",
  fontFamily: "ui-sans-serif, system-ui, sans-serif",
};

let palette: ChartPalette | null = null;

function readPalette(): ChartPalette {
  if (typeof document === "undefined") return FALLBACK;
  const root = getComputedStyle(document.documentElement);
  const out = { ...FALLBACK };
  for (const [key, token] of Object.entries(TOKENS) as [keyof typeof TOKENS, string][]) {
    const v = root.getPropertyValue(token).trim();
    if (v) out[key] = v;
  }
  out.fontFamily = getComputedStyle(document.body).fontFamily || FALLBACK.fontFamily;
  return out;
}

/** The current theme's chart colors. Cheap; safe to call per frame. */
export const chartPalette = (): ChartPalette => (palette ??= readPalette());

// --- Theme store -----------------------------------------------------------------
const listeners = new Set<() => void>();

function currentTheme(): ThemeName {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setTheme(theme: ThemeName) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {}
  palette = readPalette();
  applyThemeColor(getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || THEME_COLORS[theme]);
  listeners.forEach((fn) => fn());
}

/** The active theme; re-renders on change. The chart palette is already updated when it does. */
export function useTheme(): ThemeName {
  return useSyncExternalStore(subscribe, currentTheme, () => "dark");
}
