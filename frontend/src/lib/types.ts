import type { IndicatorInstance } from "./indicatorModel";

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
  /** Instrument facts the server adds to listings (see lib/markets.ts Instrument). */
  currency?: string;
  assetClass?: string;
  /** Display name when the symbol alone doesn't say what it is (e.g. "Gold (XAU/USD) perpetual"). */
  name?: string;
  tickSize?: number | null;
  timezone?: string;
  calendarId?: string;
}


export interface Ticker {
  symbol: string;
  price: number;
  open: number;
  high: number;
  low: number;
  /** Day change in %; null when the previous close is not known (Indian markets), shown as a dash. */
  changePct: number | null;
  quoteVolume: number;
  /** `changePct` is null now but the previous close is being read and will come. */
  changePending?: boolean;
}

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
  indicators: IndicatorInstance[];
  chartType: ChartType;
  scale: ScaleMode;
}

/** Chart grids. `quick` ones get a toolbar button; the rest are picked from the layouts menu. */
export const LAYOUTS = [
  { value: "1", label: "Single chart", count: 1, quick: true },
  { value: "2", label: "2 charts side by side", count: 2, quick: true },
  { value: "2r", label: "2 charts stacked", count: 2, quick: true },
  { value: "3", label: "3 charts", count: 3, quick: false },
  { value: "4", label: "4 charts", count: 4, quick: true },
  { value: "6", label: "6 charts", count: 6, quick: false },
  { value: "8", label: "8 charts", count: 8, quick: false },
] as const;

/** Most charts any layout shows. */
export const MAX_CHARTS = 8;

export type Layout = (typeof LAYOUTS)[number]["value"];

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
