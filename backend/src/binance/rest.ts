import { BINANCE_REST, type Interval } from "../config.js";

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

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${BINANCE_REST}${path}`);
  if (!res.ok) {
    throw new Error(`Binance ${res.status}: ${await res.text()}`);
  }
  return res.json() as Promise<T>;
}

type RawKline = [number, string, string, string, string, string, ...unknown[]];

const BINANCE_KLINE_MAX = 1000;

/**
 * Most recent `limit` candles. Binance caps one request at 1000, so larger
 * limits page backwards with `endTime` until enough history is collected.
 */
export async function getKlines(symbol: string, interval: Interval, limit = 500): Promise<Candle[]> {
  const pages: RawKline[][] = [];
  let remaining = limit;
  let endTime: number | undefined;
  while (remaining > 0) {
    const n = Math.min(BINANCE_KLINE_MAX, remaining);
    const raw = await getJson<RawKline[]>(
      `/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${n}${endTime ? `&endTime=${endTime}` : ""}`,
    );
    if (raw.length === 0) break;
    pages.unshift(raw);
    remaining -= raw.length;
    if (raw.length < n) break; // reached the start of the symbol's history
    endTime = raw[0][0] - 1;
  }
  return pages.flat().map((k) => ({
    time: Math.floor(k[0] / 1000),
    open: +k[1],
    high: +k[2],
    low: +k[3],
    close: +k[4],
    volume: +k[5],
  }));
}

let symbolCache: { at: number; data: SymbolInfo[] } | null = null;
const SYMBOL_TTL = 60 * 60 * 1000;

export async function getSymbols(): Promise<SymbolInfo[]> {
  if (symbolCache && Date.now() - symbolCache.at < SYMBOL_TTL) return symbolCache.data;
  const info = await getJson<{
    symbols: { symbol: string; baseAsset: string; quoteAsset: string; status: string; isSpotTradingAllowed: boolean }[];
  }>("/api/v3/exchangeInfo?permissions=SPOT");
  const data = info.symbols
    .filter((s) => s.status === "TRADING" && s.isSpotTradingAllowed)
    .map(({ symbol, baseAsset, quoteAsset }) => ({ symbol, baseAsset, quoteAsset }));
  symbolCache = { at: Date.now(), data };
  return data;
}

interface Raw24h {
  symbol: string;
  lastPrice: string;
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  priceChangePercent: string;
  quoteVolume: string;
}

export async function getTickers(symbols: string[]): Promise<Ticker[]> {
  if (symbols.length === 0) return [];
  const raw = await getJson<Raw24h[]>(
    `/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(symbols))}`,
  );
  return raw.map((t) => ({
    symbol: t.symbol,
    price: +t.lastPrice,
    open: +t.openPrice,
    high: +t.highPrice,
    low: +t.lowPrice,
    changePct: +t.priceChangePercent,
    quoteVolume: +t.quoteVolume,
  }));
}
