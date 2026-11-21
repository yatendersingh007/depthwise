import { ApiError, apiRequest } from "@/lib/api";
import type { ExchangeId, MarketType } from "@/lib/markets";
import type { Interval, Liquidation } from "@/lib/types";

export interface RatioPoint {
  time: number;
  ratio: number;
  long: number;
  short: number;
}

export interface DerivSummary {
  symbol: string;
  markPrice: number;
  indexPrice: number;
  fundingRate: number;
  interestRate: number;
  nextFundingTime: number;
  time: number;
  openInterest: number | null;
  openInterestValue: number | null;
  openInterestChange24h: number | null;
  longShort: RatioPoint | null;
  topTraders: RatioPoint | null;
  /** When the server built this summary (ms); absent from older servers. */
  asOf?: number;
}

export interface FundingPoint {
  time: number;
  rate: number;
  markPrice: number | null;
}

export interface OpenInterestPoint {
  time: number;
  openInterest: number;
  value: number;
}

export interface VenueError {
  error: string;
  regionBlocked: boolean;
}

export interface VenueVolume {
  exchange: ExchangeId;
  market: MarketType;
  symbol: string;
  price: number | null;
  changePct: number | null;
  quoteVolume: number;
  share: number;
  error?: VenueError;
}

export interface AggregateVolume {
  base: string;
  quote: string;
  total: number;
  spot: number;
  perp: number;
  venues: VenueVolume[];
  time: number;
}

export interface AggregateLevel {
  price: number;
  qty: number;
  venues: Partial<Record<ExchangeId, number>>;
}

export interface AggregateDepth {
  base: string;
  quote: string;
  market: MarketType;
  step: number;
  bestBid: number | null;
  bestAsk: number | null;
  bids: AggregateLevel[];
  asks: AggregateLevel[];
  sources: { exchange: ExchangeId; ok: boolean; bestBid: number | null; bestAsk: number | null; error?: VenueError }[];
  time: number;
}

/** Periods Binance keeps open-interest statistics for. */
export type StatPeriod = "5m" | "15m" | "30m" | "1h" | "2h" | "4h" | "6h" | "12h" | "1d";

/** The statistics period closest to a chart interval (Binance keeps nothing finer than 5m or coarser than 1d). */
export function statPeriodFor(interval: Interval): StatPeriod {
  const direct: Partial<Record<Interval, StatPeriod>> = { "15m": "15m", "30m": "30m", "1h": "1h", "2h": "2h", "4h": "4h", "6h": "6h", "12h": "12h" };
  if (direct[interval]) return direct[interval];
  return interval === "1m" || interval === "3m" || interval === "5m" ? "5m" : "1d";
}

const get = <T>(path: string, signal?: AbortSignal) => apiRequest<T>(`/api/markets${path}`, { signal });
const q = (params: Record<string, string | number | undefined>) =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");

export const fetchDerivSummary = (symbol: string, signal?: AbortSignal) => get<DerivSummary>(`/derivs/summary?${q({ symbol })}`, signal);

export const fetchFunding = (symbol: string, limit: number, signal?: AbortSignal) => get<FundingPoint[]>(`/derivs/funding?${q({ symbol, limit })}`, signal);

export const fetchOpenInterest = (symbol: string, period: StatPeriod, limit: number, signal?: AbortSignal) =>
  get<OpenInterestPoint[]>(`/derivs/oi?${q({ symbol, period, limit })}`, signal);

export const fetchLiquidations = (symbol: string, limit: number, signal?: AbortSignal) =>
  get<Liquidation[]>(`/derivs/liquidations?${q({ symbol, limit })}`, signal);

export const fetchAggregateVolume = (base: string, quote: string, signal?: AbortSignal) => get<AggregateVolume>(`/aggregate/volume?${q({ base, quote })}`, signal);

export const fetchAggregateDepth = (base: string, quote: string, market: MarketType, levels: number, signal?: AbortSignal) =>
  get<AggregateDepth>(`/aggregate/depth?${q({ base, quote, market, levels })}`, signal);

/** A short, user-facing reason for a failed request. */
export function describeError(err: unknown, symbol?: string): string {
  if (err instanceof ApiError) {
    if (err.status === 451) return err.message;
    if (err.status === 400 && symbol) return `No Binance USD-M perpetual for ${symbol}.`;
    return err.message;
  }
  if (err instanceof TypeError) return "Can't reach the server. Check your connection.";
  return err instanceof Error ? err.message : "Something went wrong.";
}

export const isAbort = (err: unknown) => err instanceof DOMException && err.name === "AbortError";
