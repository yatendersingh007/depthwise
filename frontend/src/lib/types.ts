export const TIMEFRAMES = [
  { label: "1m", value: "1m" },
  { label: "5m", value: "5m" },
  { label: "15m", value: "15m" },
  { label: "1H", value: "1h" },
  { label: "4H", value: "4h" },
  { label: "1D", value: "1d" },
] as const;

export type Interval = (typeof TIMEFRAMES)[number]["value"];

export interface Candle {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SymbolInfo {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
}

export interface Ticker {
  symbol: string;
  price: number;
  open: number;
  high: number;
  low: number;
  changePct: number;
  quoteVolume: number;
}

export type IndicatorKey = "sma" | "ema" | "bb" | "vwap" | "rsi" | "stochRsi" | "macd" | "atr";

export interface IndicatorSettings {
  sma: { enabled: boolean; period: number };
  ema: { enabled: boolean; period: number };
  bb: { enabled: boolean; period: number; mult: number };
  vwap: { enabled: boolean };
  rsi: { enabled: boolean; period: number };
  stochRsi: { enabled: boolean; rsiPeriod: number; stochPeriod: number; k: number; d: number };
  macd: { enabled: boolean; fast: number; slow: number; signal: number };
  atr: { enabled: boolean; period: number };
}

export const DEFAULT_INDICATORS: IndicatorSettings = {
  sma: { enabled: true, period: 20 },
  ema: { enabled: true, period: 50 },
  bb: { enabled: false, period: 20, mult: 2 },
  vwap: { enabled: false },
  rsi: { enabled: true, period: 14 },
  stochRsi: { enabled: false, rsiPeriod: 14, stochPeriod: 14, k: 3, d: 3 },
  macd: { enabled: false, fast: 12, slow: 26, signal: 9 },
  atr: { enabled: false, period: 14 },
};

/** Seconds per bar, used to place drawings beyond the last candle. */
export const INTERVAL_SECONDS: Record<Interval, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
};

/** One cell of the chart grid. */
export interface ChartConfig {
  symbol: string;
  interval: Interval;
  indicators: IndicatorSettings;
}

export const LAYOUTS = [
  { value: "1", label: "Single chart", count: 1 },
  { value: "2", label: "2 charts side by side", count: 2 },
  { value: "2r", label: "2 charts stacked", count: 2 },
  { value: "4", label: "4 charts", count: 4 },
] as const;

export type Layout = (typeof LAYOUTS)[number]["value"];

export type DrawingTool = "cursor" | "trend" | "hline" | "fib" | "alert";

/** A chart location: bar open time (unix seconds) and price. */
export interface Anchor {
  time: number;
  price: number;
}

export type Drawing =
  | { id: string; type: "trend"; a: Anchor; b: Anchor }
  | { id: string; type: "fib"; a: Anchor; b: Anchor }
  | { id: string; type: "hline"; price: number };

export interface PriceAlert {
  id: string;
  symbol: string;
  price: number;
  /** "above": fires when price rises to the level; "below": when it falls to it. */
  direction: "above" | "below";
  createdAt: number;
  triggeredAt?: number;
}

export type ServerMessage =
  | { type: "kline"; symbol: string; interval: string; candle: Candle; closed: boolean }
  | { type: "ticker"; ticker: Ticker };
