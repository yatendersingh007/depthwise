import { BINANCE_REST, type Interval } from "../config.js";
import { cached, getJson as getUpstreamJson } from "../exchanges/http.js";

export interface Candle {
  time: number; // unix seconds (open time)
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
  /** Smallest price step (Binance PRICE_FILTER tickSize), when the listing gives one. */
  tickSize?: number;
}

/** The PRICE_FILTER tickSize of a Binance symbol's filters, or undefined. */
export function priceTick(filters: readonly { filterType: string; tickSize?: string }[] | undefined): number | undefined {
  const t = Number(filters?.find((f) => f.filterType === "PRICE_FILTER")?.tickSize);
  return Number.isFinite(t) && t > 0 ? t : undefined;
}

export interface Ticker {
  symbol: string;
  price: number;
  open: number;
  high: number;
  low: number;
  /**
   * Day change in %. Null when the previous close is not known (Dhan markets): never 0, which would
   * read as "unchanged". A market that has not traded, or one whose close is still being read.
   */
  changePct: number | null;
  quoteVolume: number;
  /** `changePct` is null now but the previous close is being read and will come (a big Dhan batch). */
  changePending?: boolean;
}

export const getJson = <T>(path: string): Promise<T> => getUpstreamJson<T>("Binance", `${BINANCE_REST}${path}`);

/** [openTime, open, high, low, close, volume, closeTime, quoteVolume, trades, takerBuyBaseVolume, ...] */
export type RawKline = [number, string, string, string, string, string, number, string, number, string, ...unknown[]];

const BINANCE_KLINE_MAX = 1000;

export interface KlineQuery {
  limit: number;
  /** Open time in ms; with it, candles are read forwards from here. */
  startTime?: number;
  /** Open time in ms; nothing after it is returned. */
  endTime?: number;
}

export const toCandle = (k: RawKline): Candle => ({
  time: Math.floor(k[0] / 1000),
  open: +k[1],
  high: +k[2],
  low: +k[3],
  close: +k[4],
  volume: +k[5],
});

/**
 * Up to `limit` raw klines. Binance caps one request at 1000, so larger limits
 * are paged. Without `startTime` this returns the latest klines up to
 * `endTime` (paging backwards); with it, klines from `startTime` onwards.
 */
export async function getRawKlines(symbol: string, interval: Interval, q: KlineQuery): Promise<RawKline[]> {
  const base = `/api/v3/klines?symbol=${symbol}&interval=${interval}`;
  const pages: RawKline[][] = [];
  let remaining = q.limit;

  if (q.startTime != null) {
    let start = q.startTime;
    while (remaining > 0) {
      const n = Math.min(BINANCE_KLINE_MAX, remaining);
      const raw = await getJson<RawKline[]>(`${base}&limit=${n}&startTime=${start}${q.endTime != null ? `&endTime=${q.endTime}` : ""}`);
      if (raw.length === 0) break;
      pages.push(raw);
      remaining -= raw.length;
      if (raw.length < n) break; // reached endTime or the latest candle
      start = raw[raw.length - 1][0] + 1;
    }
    return pages.flat();
  }

  let endTime = q.endTime;
  while (remaining > 0) {
    const n = Math.min(BINANCE_KLINE_MAX, remaining);
    const raw = await getJson<RawKline[]>(`${base}&limit=${n}${endTime != null ? `&endTime=${endTime}` : ""}`);
    if (raw.length === 0) break;
    pages.unshift(raw);
    remaining -= raw.length;
    if (raw.length < n) break; // reached the start of the symbol's history
    endTime = raw[0][0] - 1;
  }
  return pages.flat();
}

export const getKlines = async (symbol: string, interval: Interval, q: KlineQuery): Promise<Candle[]> =>
  (await getRawKlines(symbol, interval, q)).map(toCandle);

export interface Trade {
  id: number;
  price: number;
  qty: number;
  /** ms */
  time: number;
  /** True when the buyer was the maker, i.e. the aggressor sold. */
  sell: boolean;
}

type RawAggTrade = { a: number; p: string; q: string; T: number; m: boolean };

export const toTrade = (t: RawAggTrade): Trade => ({ id: t.a, price: +t.p, qty: +t.q, time: t.T, sell: t.m });

/** Up to `limit` (max 1000) aggregate trades, oldest first: the latest ones, or from trade id `fromId` onwards. */
export async function getTrades(symbol: string, limit: number, fromId?: number): Promise<Trade[]> {
  const from = fromId != null ? `&fromId=${fromId}` : "";
  const raw = await getJson<RawAggTrade[]>(`/api/v3/aggTrades?symbol=${symbol}&limit=${limit}${from}`);
  return raw.map(toTrade);
}

export type Level = [price: number, qty: number];

export interface Depth {
  bids: Level[];
  asks: Level[];
}

export const toLevels = (raw: [string, string][]): Level[] => raw.map(([p, q]) => [+p, +q]);

export async function getDepth(symbol: string, limit: number): Promise<Depth> {
  const raw = await getJson<{ bids: [string, string][]; asks: [string, string][] }>(`/api/v3/depth?symbol=${symbol}&limit=${limit}`);
  return { bids: toLevels(raw.bids), asks: toLevels(raw.asks) };
}

let symbolCache: { at: number; data: SymbolInfo[] } | null = null;
const SYMBOL_TTL = 60 * 60 * 1000;

export async function getSymbols(): Promise<SymbolInfo[]> {
  if (symbolCache && Date.now() - symbolCache.at < SYMBOL_TTL) return symbolCache.data;
  const info = await getJson<{
    symbols: {
      symbol: string;
      baseAsset: string;
      quoteAsset: string;
      status: string;
      isSpotTradingAllowed: boolean;
      filters?: { filterType: string; tickSize?: string }[];
    }[];
  }>("/api/v3/exchangeInfo?permissions=SPOT");
  const data = info.symbols
    .filter((s) => s.status === "TRADING" && s.isSpotTradingAllowed)
    .map(({ symbol, baseAsset, quoteAsset, filters }) => ({ symbol, baseAsset, quoteAsset, tickSize: priceTick(filters) }));
  symbolCache = { at: Date.now(), data };
  return data;
}

export interface Raw24h {
  symbol: string;
  lastPrice: string;
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
}

/** Binance always knows its 24h change: the number type is kept for the screener. */
export const toTicker = (t: Raw24h): Ticker & { changePct: number } => ({
  symbol: t.symbol,
  price: +t.lastPrice,
  open: +t.openPrice,
  high: +t.highPrice,
  low: +t.lowPrice,
  changePct: +t.priceChangePercent,
  quoteVolume: +t.quoteVolume,
});

/** Above this many symbols one all-market call (weight 80, shared for 3 s) is cheaper than a listed one. */
export const ALL_TICKERS_FROM = 20;

/** Every spot market's 24h ticker, shared by all callers for 3 s (market lists poll whole categories). */
const allTickers = cached(3000, async () => (await getJson<Raw24h[]>("/api/v3/ticker/24hr")).map(toTicker));

export async function getTickers(symbols: string[]): Promise<Ticker[]> {
  if (symbols.length === 0) return [];
  if (symbols.length > ALL_TICKERS_FROM) {
    const want = new Set(symbols);
    return (await allTickers()).filter((t) => want.has(t.symbol));
  }
  const raw = await getJson<Raw24h[]>(
    `/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(symbols))}`,
  );
  return raw.map(toTicker);
}
