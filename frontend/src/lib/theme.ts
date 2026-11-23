import { useSyncExternalStore } from "react";
import { THEME_COLORS, THEME_KEY, applyThemeColor } from "./themeBoot";

export type ThemeName = "dark" | "light";

/**
 * Colors for canvas-drawn UI (Lightweight Charts, drawing labels). The values
 * come from the `--chart-*` tokens in globals.css, so CSS stays the single
 * source of truth; canvases simply cannot read CSS variables themselves.
 */
export interface ChartPalette {
  /** Opaque chart surface: chips, label backs, image exports. */
  bg: string;
  /** The plot's own background (`--chart-plot`): transparent, so the cell's glass shows through. */
  plot: string;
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
  /** Card surface and edge for canvas-drawn cards (the trade planner): `--chart-card`, `--border-strong`. */
  card: string;
  cardBorder: string;
  /** The data palette `--data-1..8` (drawing colors, Fib levels), in token order. */
  data: string[];
  fontFamily: string;
  /** Monospace stack for numbers drawn on the canvas (`--font-mono-stack`). */
  monoFamily: string;
}

type ColorKey = Exclude<keyof ChartPalette, "fontFamily" | "monoFamily" | "data">;

/** Number of `--data-N` tokens. */
export const DATA_COLORS = 8;

const TOKENS: Record<ColorKey, string> = {
  bg: "--chart-bg",
  plot: "--chart-plot",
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
  card: "--chart-card",
  cardBorder: "--border-strong",
};

/** Used before the stylesheet is readable (never on screen in practice). */
const FALLBACK: ChartPalette = {
  bg: "#0b0c18",
  plot: "rgba(0,0,0,0)",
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
  card: "rgba(17,19,37,0.96)",
  cardBorder: "rgba(255,255,255,0.14)",
  data: ["#3b9eff", "#2dd4bf", "#f5b942", "#b07cff", "#f472b6", "#a3e635", "#fb923c", "#8b93a7"],
  fontFamily: "ui-sans-serif, system-ui, sans-serif",
  monoFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
};

let palette: ChartPalette | null = null;

function readPalette(): ChartPalette {
  if (typeof document === "undefined") return FALLBACK;
  const root = getComputedStyle(document.documentElement);
  const out = { ...FALLBACK, data: [...FALLBACK.data] };
  for (const [key, token] of Object.entries(TOKENS) as [ColorKey, string][]) {
    const v = root.getPropertyValue(token).trim();
    if (v) out[key] = v;
  }
  for (let i = 0; i < DATA_COLORS; i++) {
    const v = root.getPropertyValue(`--data-${i + 1}`).trim();
    if (v) out.data[i] = v;
  }
  out.fontFamily = getComputedStyle(document.body).fontFamily || FALLBACK.fontFamily;
  // --font-mono (set by next/font on <html>) is a plain family list; --font-mono-stack holds var().
  const mono = root.getPropertyValue("--font-mono").trim();
  out.monoFamily = mono ? `${mono}, ${FALLBACK.monoFamily}` : FALLBACK.monoFamily;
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
