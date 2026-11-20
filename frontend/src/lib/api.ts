import type { Candle, Interval, SymbolInfo, Ticker } from "./types";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
export const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? API_URL.replace(/^http/, "ws") + "/ws";

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { signal });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

export const fetchKlines = (symbol: string, interval: Interval, signal?: AbortSignal, limit = 1000) =>
  get<Candle[]>(`/api/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`, signal);

export const fetchSymbols = (quote = "USDT") => get<SymbolInfo[]>(`/api/symbols?quote=${quote}`);

export const fetchTickers = (symbols: string[]) =>
  get<Ticker[]>(`/api/tickers?symbols=${symbols.join(",")}`);
