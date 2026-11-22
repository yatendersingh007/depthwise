import { enabledCryptoVenues, getAdapter } from "./index.js";
import { UpstreamError } from "./http.js";
import { type ExchangeId, type Level, type MarketType } from "./types.js";

/** Why a venue is missing from an aggregate. */
export interface VenueError {
  error: string;
  regionBlocked: boolean;
}

const venueError = (err: unknown): VenueError => ({
  error: err instanceof Error ? err.message : "Upstream error",
  regionBlocked: err instanceof UpstreamError && err.regionBlocked,
});

// ---- 24h volume ---------------------------------------------------------------------

export interface VenueVolume {
  exchange: ExchangeId;
  market: MarketType;
  symbol: string;
  price: number | null;
  changePct: number | null;
  /** In the quote asset; 0 when the venue has no such market. */
  quoteVolume: number;
  /** Fraction of the total. */
  share: number;
  error?: VenueError;
}

export interface AggregateVolume {
  base: string;
  quote: string;
  total: number;
  /** Total per market type. */
  spot: number;
  perp: number;
  venues: VenueVolume[];
  time: number;
}

/** 24h quote volume of BASE/QUOTE on every enabled venue and market, largest first. */
export async function aggregateVolume(base: string, quote: string): Promise<AggregateVolume> {
  const symbol = `${base}${quote}`;
  const jobs = enabledCryptoVenues().flatMap((exchange) =>
    (["spot", "perp"] as const).map(async (market): Promise<VenueVolume> => {
      const row = { exchange, market, symbol, price: null, changePct: null, quoteVolume: 0, share: 0 };
      try {
        const [t] = await getAdapter(exchange, market).tickers([symbol]);
        return t ? { ...row, price: t.price, changePct: t.changePct, quoteVolume: t.quoteVolume } : row;
      } catch (err) {
        return { ...row, error: venueError(err) };
      }
    }),
  );
  const venues = await Promise.all(jobs);
  return summarizeVolume(base, quote, venues);
}

export function summarizeVolume(base: string, quote: string, venues: VenueVolume[]): AggregateVolume {
  const total = venues.reduce((s, v) => s + v.quoteVolume, 0);
  const sum = (m: MarketType) => venues.filter((v) => v.market === m).reduce((s, v) => s + v.quoteVolume, 0);
  return {
    base,
    quote,
    total,
    spot: sum("spot"),
    perp: sum("perp"),
    venues: venues.map((v) => ({ ...v, share: total ? v.quoteVolume / total : 0 })).sort((a, b) => b.quoteVolume - a.quoteVolume),
    time: Date.now(),
  };
}

// ---- Order book -----------------------------------------------------------------------

export interface VenueBook {
  exchange: ExchangeId;
  bids: Level[];
  asks: Level[];
}

export interface AggregateLevel {
  price: number;
  /** Base-asset quantity summed over venues. */
  qty: number;
  venues: Partial<Record<ExchangeId, number>>;
}

export interface MergedBook {
  step: number;
  bestBid: number | null;
  bestAsk: number | null;
  bids: AggregateLevel[];
  asks: AggregateLevel[];
}

/** A 1/2/5 × 10^k step close to one basis point of the price. */
export function niceStep(price: number): number {
  if (!(price > 0)) return 1;
  const raw = price * 0.0001;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag;
}

const decimalsOf = (step: number) => Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));

/**
 * Merges venue books into price buckets of `step` (bids rounded down, asks up,
 * so a bucket never looks better than its levels) and keeps the best `depth`
 * buckets per side.
 */
export function mergeBooks(books: VenueBook[], step: number, depth: number): MergedBook {
  const dp = decimalsOf(step);
  const bucket = (price: number, side: "bid" | "ask") => {
    const k = price / step;
    // Snap values a float error away from a bucket edge onto that edge.
    const n = Math.abs(k - Math.round(k)) < 1e-9 ? Math.round(k) : side === "bid" ? Math.floor(k) : Math.ceil(k);
    return +(n * step).toFixed(dp);
  };
  const side = (pick: (b: VenueBook) => Level[], kind: "bid" | "ask") => {
    const map = new Map<number, AggregateLevel>();
    for (const b of books) {
      for (const [price, qty] of pick(b)) {
        if (!(qty > 0)) continue;
        const p = bucket(price, kind);
        let lvl = map.get(p);
        if (!lvl) map.set(p, (lvl = { price: p, qty: 0, venues: {} }));
        lvl.qty += qty;
        lvl.venues[b.exchange] = (lvl.venues[b.exchange] ?? 0) + qty;
      }
    }
    return [...map.values()].sort((a, b) => (kind === "bid" ? b.price - a.price : a.price - b.price)).slice(0, depth);
  };
  const best = (pick: (b: VenueBook) => Level[], cmp: (a: number, b: number) => number) => {
    const tops = books.map((b) => pick(b)[0]?.[0]).filter((p): p is number => p != null);
    return tops.length ? tops.reduce((a, b) => (cmp(a, b) >= 0 ? a : b)) : null;
  };
  return {
    step,
    bestBid: best((b) => b.bids, (a, b) => a - b),
    bestAsk: best((b) => b.asks, (a, b) => b - a),
    bids: side((b) => b.bids, "bid"),
    asks: side((b) => b.asks, "ask"),
  };
}

export interface AggregateDepth extends MergedBook {
  base: string;
  quote: string;
  market: MarketType;
  sources: { exchange: ExchangeId; ok: boolean; bestBid: number | null; bestAsk: number | null; error?: VenueError }[];
  time: number;
}

/** The order books of BASE/QUOTE on every enabled venue merged into one. */
export async function aggregateDepth(base: string, quote: string, market: MarketType, depth: number, step?: number): Promise<AggregateDepth> {
  const symbol = `${base}${quote}`;
  const results = await Promise.all(
    enabledCryptoVenues().map(async (exchange) => {
      try {
        const d = await getAdapter(exchange, market).depth(symbol, 200);
        return { exchange, ok: true as const, book: { exchange, ...d } };
      } catch (err) {
        return { exchange, ok: false as const, error: venueError(err) };
      }
    }),
  );
  const books = results.flatMap((r) => (r.ok ? [r.book] : []));
  const mid = (() => {
    const bid = books.map((b) => b.bids[0]?.[0]).find((p) => p != null);
    const ask = books.map((b) => b.asks[0]?.[0]).find((p) => p != null);
    return bid != null && ask != null ? (bid + ask) / 2 : (bid ?? ask ?? 0);
  })();
  const merged = mergeBooks(books, step && step > 0 ? step : niceStep(mid), depth);
  return {
    base,
    quote,
    market,
    ...merged,
    sources: results.map((r) =>
      r.ok
        ? { exchange: r.exchange, ok: true, bestBid: r.book.bids[0]?.[0] ?? null, bestAsk: r.book.asks[0]?.[0] ?? null }
        : { exchange: r.exchange, ok: false, bestBid: null, bestAsk: null, error: r.error },
    ),
    time: Date.now(),
  };
}
