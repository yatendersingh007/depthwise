/** Every Binance interval. `favorite` ones get a button; the rest live in the dropdown. */
export const TIMEFRAMES = [
  { label: "1m", value: "1m", group: "Minutes", favorite: true },
  { label: "3m", value: "3m", group: "Minutes", favorite: false },
  { label: "5m", value: "5m", group: "Minutes", favorite: true },
  { label: "15m", value: "15m", group: "Minutes", favorite: true },
  { label: "30m", value: "30m", group: "Minutes", favorite: false },
  { label: "1H", value: "1h", group: "Hours", favorite: true },
  { label: "2H", value: "2h", group: "Hours", favorite: false },
  { label: "4H", value: "4h", group: "Hours", favorite: true },
  { label: "6H", value: "6h", group: "Hours", favorite: false },
  { label: "12H", value: "12h", group: "Hours", favorite: false },
  { label: "1D", value: "1d", group: "Days", favorite: true },
  { label: "3D", value: "3d", group: "Days", favorite: false },
  { label: "1W", value: "1w", group: "Days", favorite: false },
  { label: "1M", value: "1M", group: "Days", favorite: false },
] as const;

export type Interval = (typeof TIMEFRAMES)[number]["value"];

export const intervalLabel = (i: Interval) => TIMEFRAMES.find((t) => t.value === i)?.label ?? i;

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

/** Seconds per bar, used to place drawings beyond the last candle (a month is approximated as 30 days). */
export const INTERVAL_SECONDS: Record<Interval, number> = {
  "1m": 60,
  "3m": 180,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "4h": 14400,
  "6h": 21600,
  "12h": 43200,
  "1d": 86400,
  "3d": 259200,
  "1w": 604800,
  "1M": 2592000,
};

export const CHART_TYPES = [
  { value: "candles", label: "Candles" },
  { value: "hollow", label: "Hollow candles" },
  { value: "bars", label: "Bars" },
  { value: "line", label: "Line" },
  { value: "area", label: "Area" },
  { value: "heikin", label: "Heikin Ashi" },
] as const;

export type ChartType = (typeof CHART_TYPES)[number]["value"];

/** Price axis mode: linear, logarithmic, or % change from the first visible bar. */
export type ScaleMode = "normal" | "log" | "percent";

/** One cell of the chart grid. */
export interface ChartConfig {
  symbol: string;
  interval: Interval;
  indicators: IndicatorSettings;
  chartType: ChartType;
  scale: ScaleMode;
}

export const LAYOUTS = [
  { value: "1", label: "Single chart", count: 1 },
  { value: "2", label: "2 charts side by side", count: 2 },
  { value: "2r", label: "2 charts stacked", count: 2 },
  { value: "4", label: "4 charts", count: 4 },
] as const;

export type Layout = (typeof LAYOUTS)[number]["value"];

export type DrawingTool = "cursor" | "trend" | "ray" | "hline" | "rect" | "channel" | "fib" | "text" | "measure" | "alert";

/** A chart location: bar open time (unix seconds) and price. */
export interface Anchor {
  time: number;
  price: number;
}

interface DrawingBase {
  id: string;
  /** Overrides the tool's default color. */
  color?: string;
}

/** Two-point drawings: a segment, a ray from a through b, a box, a Fib range or a measured range. */
export type TwoPointDrawing = DrawingBase & { type: "trend" | "ray" | "rect" | "fib" | "measure"; a: Anchor; b: Anchor };

export type Drawing =
  | TwoPointDrawing
  /** A trend line a-b plus a parallel copy shifted by `offset` in price. */
  | (DrawingBase & { type: "channel"; a: Anchor; b: Anchor; offset: number })
  | (DrawingBase & { type: "hline"; price: number })
  | (DrawingBase & { type: "text"; a: Anchor; text: string });

export type DrawingType = Drawing["type"];

export interface PriceAlert {
  id: string;
  symbol: string;
  price: number;
  /** "above": fires when price rises to the level; "below": when it falls to it. */
  direction: "above" | "below";
  createdAt: number;
  triggeredAt?: number;
}

/** [price, quantity] */
export type BookLevel = [number, number];

export interface MarketTrade {
  id: number;
  price: number;
  qty: number;
  /** ms */
  time: number;
  /** The aggressor sold (hit the bid). */
  sell: boolean;
}

/** Mark price and funding of a Binance USD-M perpetual. */
export interface MarkInfo {
  markPrice: number;
  indexPrice: number;
  /** Fraction per funding interval, e.g. 0.0001 = 0.01%. */
  fundingRate: number;
  /** ms */
  nextFundingTime: number;
  /** ms */
  time: number;
}

/** A forced liquidation; `side` is the position that was closed. */
export interface Liquidation {
  symbol: string;
  side: "long" | "short";
  price: number;
  qty: number;
  notional: number;
  /** ms */
  time: number;
}

export type ServerMessage =
  | { type: "kline"; symbol: string; interval: string; candle: Candle; closed: boolean }
  | { type: "ticker"; ticker: Ticker }
  | { type: "depth"; symbol: string; bids: BookLevel[]; asks: BookLevel[] }
  | { type: "trades"; symbol: string; trades: MarketTrade[] }
  | { type: "mark"; symbol: string; mark: MarkInfo }
  | { type: "liquidations"; symbol: string; liquidations: Liquidation[] };
