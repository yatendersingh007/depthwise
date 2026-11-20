import { atr, bollinger, ema, macd, rsi, sma, stochRsi, vwap, type Series } from "./indicators";
import type { Candle, IndicatorSettings } from "./types";

export const COLORS = {
  sma: "#f5b942",
  ema: "#3b9eff",
  bb: "#2dd4bf",
  bbBand: "rgba(45,212,191,0.55)",
  vwap: "#e879f9",
  rsi: "#b07cff",
  stochK: "#3b9eff",
  stochD: "#f59e0b",
  macd: "#3b9eff",
  signal: "#f59e0b",
  atr: "#f87171",
  histUp: "rgba(34,197,94,0.35)",
  histDown: "rgba(239,68,68,0.35)",
  level: "#5b6478",
};

/**
 * One drawable line or histogram. `pane` is "main" for overlays on the price
 * chart; any other value is a group that gets its own pane below, in order of
 * first appearance.
 */
export interface Plot {
  id: string;
  pane: string;
  type: "line" | "histogram";
  title: string;
  color: string;
  lineWidth?: 1 | 2;
  values: Series;
  /** Per-point colors (histograms). */
  colors?: (string | undefined)[];
  /** Dashed reference levels, e.g. RSI 70/30. */
  levels?: number[];
  lastValueVisible?: boolean;
  precision?: number;
}

const signColors = (values: Series) =>
  values.map((v) => (v == null ? undefined : v >= 0 ? COLORS.histUp : COLORS.histDown));

export function indicatorPlots(candles: Candle[], s: IndicatorSettings): Plot[] {
  const closes = candles.map((c) => c.close);
  const plots: Plot[] = [];

  if (s.sma.enabled) {
    plots.push({ id: "sma", pane: "main", type: "line", title: `SMA ${s.sma.period}`, color: COLORS.sma, values: sma(closes, s.sma.period) });
  }
  if (s.ema.enabled) {
    plots.push({ id: "ema", pane: "main", type: "line", title: `EMA ${s.ema.period}`, color: COLORS.ema, values: ema(closes, s.ema.period) });
  }
  if (s.bb.enabled) {
    const b = bollinger(closes, s.bb.period, s.bb.mult);
    const band = { pane: "main", type: "line" as const, title: "", color: COLORS.bbBand, lineWidth: 1 as const, lastValueVisible: false };
    plots.push({ id: "bb.mid", pane: "main", type: "line", title: `BB ${s.bb.period} ${s.bb.mult}`, color: COLORS.bb, lineWidth: 1, values: b.middle });
    plots.push({ ...band, id: "bb.up", values: b.upper });
    plots.push({ ...band, id: "bb.lo", values: b.lower });
  }
  if (s.vwap.enabled) {
    plots.push({ id: "vwap", pane: "main", type: "line", title: "VWAP", color: COLORS.vwap, values: vwap(candles) });
  }
  if (s.rsi.enabled) {
    plots.push({
      id: "rsi",
      pane: "rsi",
      type: "line",
      title: `RSI ${s.rsi.period}`,
      color: COLORS.rsi,
      values: rsi(closes, s.rsi.period),
      levels: [70, 30],
      precision: 2,
    });
  }
  if (s.stochRsi.enabled) {
    const { rsiPeriod, stochPeriod, k, d } = s.stochRsi;
    const st = stochRsi(closes, rsiPeriod, stochPeriod, k, d);
    plots.push({
      id: "stoch.k",
      pane: "stochRsi",
      type: "line",
      title: `StochRSI ${k} ${d} ${rsiPeriod} ${stochPeriod}`,
      color: COLORS.stochK,
      lineWidth: 1,
      values: st.k,
      levels: [80, 20],
      precision: 2,
    });
    plots.push({ id: "stoch.d", pane: "stochRsi", type: "line", title: "%D", color: COLORS.stochD, lineWidth: 1, values: st.d, precision: 2 });
  }
  if (s.macd.enabled) {
    const { fast, slow, signal } = s.macd;
    const m = macd(closes, fast, slow, signal);
    plots.push({
      id: "macd.hist",
      pane: "macd",
      type: "histogram",
      title: "",
      color: COLORS.histUp,
      values: m.histogram,
      colors: signColors(m.histogram),
      lastValueVisible: false,
    });
    plots.push({ id: "macd", pane: "macd", type: "line", title: `MACD ${fast} ${slow} ${signal}`, color: COLORS.macd, lineWidth: 1, values: m.macd });
    plots.push({ id: "macd.signal", pane: "macd", type: "line", title: "Signal", color: COLORS.signal, lineWidth: 1, values: m.signal });
  }
  if (s.atr.enabled) {
    plots.push({ id: "atr", pane: "atr", type: "line", title: `ATR ${s.atr.period}`, color: COLORS.atr, lineWidth: 1, values: atr(candles, s.atr.period) });
  }
  return plots;
}
