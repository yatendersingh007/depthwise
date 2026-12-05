import { barsBetween, calendarFor, rewindBars } from "./calendar";
import { publicMessage } from "./publicMessage";
import { isSessionEndedResponse, reportSessionEnded } from "./sessionEnd";
import { INTERVAL_SECONDS, type BookLevel, type Candle, type Interval, type MarketTrade, type SymbolInfo, type Ticker } from "./types";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
export const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? API_URL.replace(/^http/, "ws") + "/ws";

/** A non-2xx API response. `body` is the parsed JSON error body, when there is one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiRequestInit extends Omit<RequestInit, "body"> {
  /** Sent as a JSON body. */
  json?: unknown;
}

/**
 * fetch against the API with the session cookie (credentials: "include"). Resolves to the parsed
 * JSON (undefined for 204), throws ApiError for HTTP errors and TypeError when offline.
 */
export async function apiRequest<T>(path: string, { json, headers, ...init }: ApiRequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: "include",
    headers: json === undefined ? headers : { "content-type": "application/json", ...headers },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  if (!res.ok) {
    if (isSessionEndedResponse(res.status, body)) reportSessionEnded();
    const message =
      body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : `${res.status} ${text}`;
    throw new ApiError(res.status, publicMessage(res.status, message, path), body);
  }
  return body as T;
}

const get = <T>(path: string, signal?: AbortSignal) => apiRequest<T>(path, { signal });

export interface KlineOptions {
  /** Up to 5000 per call. */
  limit?: number;
  /** Unix seconds; read forwards from this open time. */
  startTime?: number;
  /** Unix seconds; nothing after this open time. */
  endTime?: number;
  signal?: AbortSignal;
}

export function fetchKlines(symbol: string, interval: Interval, o: KlineOptions = {}) {
  let q = `symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${o.limit ?? 1000}`;
  if (o.startTime != null) q += `&startTime=${Math.max(0, Math.floor(o.startTime * 1000))}`;
  if (o.endTime != null) q += `&endTime=${Math.max(0, Math.floor(o.endTime * 1000))}`;
  return get<Candle[]>(`/api/klines?${q}`, o.signal);
}

/** The last `limit` candles that open before `before` (unix seconds). */
export const fetchOlderKlines = (symbol: string, interval: Interval, before: number, limit: number, signal?: AbortSignal) =>
  fetchKlines(symbol, interval, { limit, endTime: before - 1, signal });

export interface History {
  candles: Candle[];
  /** True when the history reaches the symbol's first ever candle. */
  complete: boolean;
}

const CHUNK = 5000;
const PARALLEL = 4;

/**
 * Up to `maxBars` of the most recent candles, for deep backtests. The newest
 * 5000 come first; older history is split into time windows of 5000 bars
 * that load a few at a time, so long histories don't wait on one long chain
 * of requests. `onProgress` gets (bars loaded, bars expected).
 *
 * Windows and the expected count follow the symbol's trading calendar (lib/calendar.ts): on a
 * market with sessions a 5000-bar window spans nights, weekends and holidays, so it covers more
 * clock time than 5000 bar lengths. Crypto (24/7) windows are plain clock arithmetic.
 */
export async function fetchHistory(
  symbol: string,
  interval: Interval,
  maxBars: number,
  signal?: AbortSignal,
  onProgress?: (loaded: number, total: number) => void,
): Promise<History> {
  const [latest, first] = await Promise.all([
    fetchKlines(symbol, interval, { limit: Math.min(maxBars, CHUNK), signal }),
    fetchKlines(symbol, interval, { startTime: 0, limit: 1, signal }),
  ]);
  const firstTime = first[0]?.time;
  if (latest.length === 0 || firstTime == null) return { candles: latest, complete: true };
  if (latest[0].time <= firstTime) return { candles: latest, complete: true };
  if (latest.length >= maxBars) return { candles: latest, complete: false };

  const step = INTERVAL_SECONDS[interval];
  const cal = calendarFor(symbol);
  const stepMs = step * 1000;
  const oldest = latest[0].time;
  const wanted = maxBars - latest.length;
  const available = barsBetween(cal, firstTime * 1000, oldest * 1000, stepMs);
  const startBound = Math.max(firstTime, Math.floor(rewindBars(cal, oldest * 1000, wanted, stepMs) / 1000));
  const total = latest.length + Math.min(wanted, available);

  const windows: { start: number; end: number }[] = [];
  for (let end = oldest - 1; end >= startBound; ) {
    const start = Math.max(startBound, Math.floor(rewindBars(cal, (end + 1) * 1000, CHUNK, stepMs) / 1000));
    windows.push({ start, end });
    end = start - 1;
  }

  const chunks: Candle[][] = [latest];
  let loaded = latest.length;
  onProgress?.(loaded, total);
  let next = 0;
  const worker = async () => {
    while (next < windows.length) {
      const w = windows[next++];
      const part = await fetchKlines(symbol, interval, { startTime: w.start, endTime: w.end, limit: CHUNK, signal });
      chunks.push(part);
      loaded += part.length;
      onProgress?.(Math.min(loaded, total), total);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, windows.length) }, worker));

  const byTime = new Map<number, Candle>();
  for (const c of chunks.flat()) byTime.set(c.time, c);
  const candles = [...byTime.values()].sort((a, b) => a.time - b.time);
  return { candles: candles.slice(-maxBars), complete: startBound <= firstTime };
}

/** A venue's listing, optionally only one quote asset (crypto venues open on their default quote). */
export const fetchSymbols = (quote: string | undefined, exchange = "binance", market = "spot") =>
  get<SymbolInfo[]>(`/api/symbols?${quote ? `quote=${encodeURIComponent(quote)}&` : ""}exchange=${encodeURIComponent(exchange)}&market=${market}`);

/** One row of a server-side listing search (GET /api/symbols?q=): listing facts plus the venue's name for it. */
export interface SymbolSearchRow extends SymbolInfo {
  name?: string;
  native?: string;
}

/**
 * Searches a venue's listing on the server (symbol prefix first, then name), for listings too big
 * to download whole (Dhan's ~10k Indian instruments). Works signed out: listings carry no prices.
 */
export const searchSymbols = (exchange: string, q: string, o: { assetClass?: string; limit?: number; signal?: AbortSignal } = {}) =>
  get<SymbolSearchRow[]>(
    `/api/symbols?exchange=${encodeURIComponent(exchange)}&q=${encodeURIComponent(q)}&limit=${o.limit ?? 50}${o.assetClass ? `&assetClass=${encodeURIComponent(o.assetClass)}` : ""}`,
    o.signal,
  );

/**
 * Snapshots for a batch of markets. Each id is URL-encoded on its own ("DHAN:M&M" keeps its "&"),
 * joined by the literal comma the server splits on. A batch that mixes venues may come back without
 * the per-user broker symbols the caller has no feed for (`X-Broker-Refused`); see refusedInBatch in lib/indianData.
 */
export const fetchTickers = (symbols: string[], signal?: AbortSignal) => get<Ticker[]>(`/api/tickers?symbols=${symbols.map(encodeURIComponent).join(",")}`, signal);

/** Symbols per /api/tickers request (the server takes up to 500; this keeps URLs short). */
export const TICKER_CHUNK = 300;

/**
 * Snapshots for any number of markets, in requests of TICKER_CHUNK symbols, one after another (the
 * server batches Indian rows into shared Dhan quote calls). A chunk that fails fails the whole call.
 */
export async function fetchTickersChunked(symbols: readonly string[], signal?: AbortSignal): Promise<Ticker[]> {
  const out: Ticker[] = [];
  for (let i = 0; i < symbols.length; i += TICKER_CHUNK) out.push(...(await fetchTickers(symbols.slice(i, i + TICKER_CHUNK), signal)));
  return out;
}

/** One row of a compact listing (GET /api/symbols?compact=1): what a market list shows per row. */
export interface ListingRow {
  symbol: string;
  name: string;
  assetClass: string;
  /** Listing exchange of a multi-exchange venue (Dhan: NSE, BSE, MCX). */
  listing?: string;
  /** Futures: "YYYY-MM-DD". */
  expiry?: string;
}

/** Which rows of a venue's listing: asset classes (comma list), listing exchange, futures only ("future") or none ("none"). */
export interface ListingFilter {
  assetClass?: string;
  listing?: string;
  contract?: "future" | "none";
}

const filterQuery = (o: ListingFilter) =>
  `${o.assetClass ? `&assetClass=${encodeURIComponent(o.assetClass)}` : ""}${o.listing ? `&listing=${o.listing}` : ""}${o.contract ? `&contract=${o.contract}` : ""}`;

/**
 * A venue's listing in compact rows, filtered on the server. Listings carry no prices, so they are
 * cached by the browser for ten minutes.
 */
export const fetchListing = (exchange: string, o: ListingFilter = {}, signal?: AbortSignal) =>
  get<ListingRow[]>(`/api/symbols?exchange=${encodeURIComponent(exchange)}&compact=1${filterQuery(o)}`, signal);

/** One row of a listing snapshot: `changePct` is null while the previous close is unknown. */
export interface SnapshotRow {
  symbol: string;
  price: number;
  changePct: number | null;
  volume: number;
}

/** Prices and day change for a whole listing: `pending` rows still have their previous close being read. */
export interface ListingSnapshot {
  total: number;
  pending: number;
  rows: SnapshotRow[];
}

/**
 * GET /api/tickers/snapshot: every row of a listing (the same filters as fetchListing) in one
 * request, so a list that sorts by change has a complete set to sort once.
 */
export async function fetchListingSnapshot(exchange: string, o: ListingFilter, signal?: AbortSignal): Promise<ListingSnapshot> {
  const raw = await get<{ total: number; pending: number; rows: [string, number, number | null, number][] }>(`/api/tickers/snapshot?exchange=${encodeURIComponent(exchange)}${filterQuery(o)}`, signal);
  return { total: raw.total, pending: raw.pending, rows: raw.rows.map(([symbol, price, changePct, volume]) => ({ symbol, price, changePct, volume })) };
}

export const fetchTrades = (symbol: string, limit = 60, signal?: AbortSignal) =>
  get<MarketTrade[]>(`/api/trades?symbol=${encodeURIComponent(symbol)}&limit=${limit}`, signal);

export const fetchDepth = (symbol: string, limit = 20, signal?: AbortSignal) =>
  get<{ bids: BookLevel[]; asks: BookLevel[] }>(`/api/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`, signal);
