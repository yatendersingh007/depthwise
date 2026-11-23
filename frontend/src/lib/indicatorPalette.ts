/**
 * Data palette for indicator series (see DESIGN.md §4): mid-saturation colors
 * that read on both the dark and the light chart background. Canvas series
 * cannot use CSS variables, so these stay literal. Defaults lead with the
 * brand-harmonious blue, cyan, violet and pink; no indicator defaults to amber
 * or orange (they stay in the picker for anyone who wants them). Colors users
 * already picked are stored on their instances and never change with these.
 */
export const COLORS = {
  blue: "#3b9eff",
  cyan: "#22d3ee",
  teal: "#2dd4bf",
  lime: "#a3e635",
  coral: "#f87171",
  pink: "#f472b6",
  magenta: "#e879f9",
  violet: "#b07cff",
  light: "#e5e7eb",
  // TradingView's default moving average is blue; the second default average is the brand cyan.
  sma: "#3b9eff",
  ema: "#22d3ee",
  bb: "#2dd4bf",
  vwap: "#e879f9",
  rsi: "#b07cff",
  stochK: "#3b9eff",
  stochD: "#f472b6",
  macd: "#3b9eff",
  signal: "#f472b6",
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
  "#22d3ee",
  "#b07cff",
  "#f472b6",
  "#2dd4bf",
  "#e879f9",
  "#22c55e",
  "#a3e635",
  "#f87171",
  "#f43f5e",
  "#8b93a7",
  "#e5e7eb",
  "#f5b942",
  "#f59e0b",
];
