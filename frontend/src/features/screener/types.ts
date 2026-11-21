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
  volSpike: number | null;
  spark: number[];
  /** Present once a derivatives source feeds the screener. */
  fundingRate?: number;
  openInterestUsd?: number;
}

export interface ScreenerSnapshot {
  updatedAt: number | null;
  tickersAt: number | null;
  coverage: { symbols: number; ready1h: number; ready4h: number };
  budget: { perMinute: number; used: number; pausedUntil: number | null };
  error: string | null;
  rows: ScreenerRow[];
}
