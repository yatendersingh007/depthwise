/**
 * Data palette for indicator series (see DESIGN.md §4): mid-saturation colors
 * that read on both the dark and the light chart background. Canvas series
 * cannot use CSS variables, so these stay literal.
 */
export const COLORS = {
  blue: "#3b9eff",
  teal: "#2dd4bf",
  lime: "#a3e635",
  gold: "#f5b942",
  amber: "#f59e0b",
  coral: "#f87171",
  pink: "#f472b6",
  magenta: "#e879f9",
  violet: "#b07cff",
  light: "#e5e7eb",
  sma: "#f5b942",
  ema: "#3b9eff",
  bb: "#2dd4bf",
  vwap: "#e879f9",
  rsi: "#b07cff",
  stochK: "#3b9eff",
  stochD: "#f59e0b",
  macd: "#3b9eff",
  signal: "#f59e0b",
  atr: "#f87171",
  up: "#22c55e",
  down: "#ef4444",
  neutral: "#8b93a7",
  histUp: "rgba(34,197,94,0.45)",
  histDown: "rgba(239,68,68,0.45)",
  level: "#5b6478",
  ichimokuBase: "#f43f5e",
  ichimokuSpanA: "#22c55e",
  ichimokuSpanB: "#ef4444",
  ichimokuLagging: "#a3a3a3",
  pivotR: "#f87171",
  pivotS: "#4ade80",
  profileUp: "rgba(34,197,94,0.32)",
  profileDown: "rgba(239,68,68,0.32)",
  profileValueUp: "rgba(34,197,94,0.55)",
  profileValueDown: "rgba(239,68,68,0.55)",
};

/** Colors offered in the per-indicator color picker. */
export const INDICATOR_SWATCHES = [
  "#3b9eff",
  "#2dd4bf",
  "#22c55e",
  "#a3e635",
  "#f5b942",
  "#f59e0b",
  "#f87171",
  "#f43f5e",
  "#e879f9",
  "#b07cff",
  "#8b93a7",
  "#e5e7eb",
];
