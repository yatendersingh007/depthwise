/** Shape of GET /api/screener (backend/src/screener/service.ts). */

export type Trend = "up" | "down" | "flat";

export interface ScreenerRow {
  symbol: string;
  base: string;
  price: number;
  changePct: number;
  quoteVolume: number;
  high: number;
  low: number;
  fromHighPct: number | null;
  fromLowPct: number | null;
  volatility: number | null;
  rsi1h: number | null;
  rsi4h: number | null;
  trend1h: Trend | null;
  trend4h: Trend | null;
  /** Present only while the server serves the 15m / 1D timeframe (asked for with `?tf=`); null while loading. */
  rsi15m?: number | null;
  rsi1d?: number | null;
  trend15m?: Trend | null;
  trend1d?: Trend | null;
  volSpike: number | null;
  spark: number[];
  /** Present once a derivatives source feeds the screener. */
  fundingRate?: number;
  openInterestUsd?: number;
}

export interface ScreenerSnapshot {
  updatedAt: number | null;
  tickersAt: number | null;
  /** ready15m / ready1d are present only while those timeframes are served. */
  coverage: { symbols: number; ready1h: number; ready4h: number; ready15m?: number; ready1d?: number };
  budget: { perMinute: number; used: number; pausedUntil: number | null };
  error: string | null;
  rows: ScreenerRow[];
}
