"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, fetchListing, fetchListingSnapshot, fetchSymbols, fetchTickersChunked, type ListingFilter, type ListingRow } from "@/lib/api";
import { accessOfError, isIndianSymbol } from "@/lib/indianData";
import {
  BINANCE_COMMODITY_PRIORITY,
  binanceRow,
  CRYPTO_PRIORITY,
  dhanRow,
  FUTURES_PRIORITY,
  indianListing,
  INDEX_PRIORITY,
  MCX_PRIORITY,
  NIFTY50,
  prioritized,
  snapshotProgress,
  underlyingOf,
  US_PRIORITY,
  withQuote,
  type CategoryId,
  type ListRow,
  type Progress,
  type RowQuote,
} from "@/lib/marketLists";
import { createRefresher, type Refresher } from "@/lib/refresher";
import { rememberInstruments, type Instrument } from "@/lib/markets";
import type { SymbolInfo, Ticker } from "@/lib/types";
import { useTickerStream } from "@/hooks/useMarketSocket";

/**
 * Data behind the Markets panel: each category's rows (loaded once per page and kept), and prices
 * for them. Prices are fetched in batches, never per row:
 *   - Binance rows (crypto, US stocks, Binance commodities): the whole list every 15 s while shown
 *     (the server answers big batches from one cached all-market 24h ticker call).
 *   - Indian rows: the rows on screen and a page around them (so a scroll finds them filled),
 *     every 5 s while shown (the server merges every visitor's rows into one cached Dhan quote call
 *     per <=1000 instruments). While a price or change sort, or the Gainers/Losers chip, needs every
 *     value, the whole listing comes as one snapshot (GET /api/tickers/snapshot, built from the
 *     shared quote cache and the stored previous closes): every 3 s while its changes are still
 *     being read, then once a minute. The list is sorted from that snapshot only, once it is
 *     complete: not from every tick and not while it fills, so the order never jumps.
 *   - The rows on screen also stream over the socket (at most STREAM_MAX), so they tick live.
 *   - A price request is never aborted for a scroll or a re-sort (lib/refresher.ts): it finishes, the
 *     next one follows it, and a failed one is tried again.
 */

const BINANCE_POLL_MS = 15_000;
const INDIA_POLL_MS = 5_000;
const INDIA_ALL_POLL_MS = 60_000;
/** The listing snapshot: often while its changes are still being read, rarely once complete. */
export const SNAPSHOT_FAST_MS = 3_000;
export const SNAPSHOT_POLL_MS = 60_000;
/** Rows fetched above and below the ones on screen. */
export const PREFETCH_ROWS = 20;
/** Visible rows that also subscribe to the live ticker stream. */
export const STREAM_MAX = 40;

const lists = new Map<string, Promise<ListRow[]>>();
const once = (key: string, load: () => Promise<ListRow[]>) => {
  let p = lists.get(key);
  if (!p) {
    p = load();
    p.catch(() => lists.delete(key));
    lists.set(key, p);
  }
  return p;
};

const binanceListings = new Map<string, Promise<(SymbolInfo & { name?: string; assetClass?: string })[]>>();
function binanceListing(market: "spot" | "perp") {
  let p = binanceListings.get(market);
  if (!p) {
    p = fetchSymbols("USDT", "binance", market).then((list) => {
      // Listings carry tick size, currency, asset class and clock: keep them for the chart and badges.
      rememberInstruments(list.map((s) => ({ ...s, id: s.symbol, tickSize: s.tickSize ?? null }) as Partial<Instrument>));
      return list as (SymbolInfo & { name?: string; assetClass?: string })[];
    });
    p.catch(() => binanceListings.delete(market));
    binanceListings.set(market, p);
  }
  return p;
}

const classOf = (s: { assetClass?: string }) => s.assetClass ?? "crypto";
const dhanRows = (rows: ListingRow[]) => rows.map(dhanRow);
const plain = (r: ListRow) => r.symbol.replace(/^DHAN:/, "");

/** The rows of a category (and variant), in its default order. `india`: the server serves Dhan. */
export function loadCategory(cat: CategoryId, variant: string, india: boolean): Promise<ListRow[]> {
  switch (cat) {
    case "crypto":
      return once(`crypto:${variant}`, async () => {
        const list = await binanceListing(variant === "perp" ? "perp" : "spot");
        return prioritized(list.filter((s) => classOf(s) === "crypto").map(binanceRow), CRYPTO_PRIORITY);
      });
    case "us":
      return once("us", async () => {
        const list = await binanceListing("perp");
        return prioritized(list.filter((s) => s.assetClass === "stock" || s.assetClass === "etf").map(binanceRow), US_PRIORITY);
      });
    case "commodities":
      return once(`commodities:${india}`, async () => {
        const [perps, mcx] = await Promise.all([binanceListing("perp"), india ? fetchListing("dhan", indianListing("commodities", variant)!) : Promise.resolve([])]);
        const binance = prioritized(perps.filter((s) => s.assetClass === "commodity").map(binanceRow), BINANCE_COMMODITY_PRIORITY);
        const indian = prioritized(withQuote(dhanRows(mcx), "INR"), MCX_PRIORITY, (r) => underlyingOf(r.symbol), (a, b) => underlyingOf(a.symbol).localeCompare(underlyingOf(b.symbol)));
        return [...binance, ...indian];
      });
    case "indices":
      return once("indices", async () => prioritized(dhanRows(await fetchListing("dhan", indianListing("indices", variant)!)), INDEX_PRIORITY, plain));
    case "india":
      return once(`india:${variant}`, async () =>
        prioritized(dhanRows(await fetchListing("dhan", indianListing("india", variant)!)), NIFTY50),
      );
    case "futures":
      return once(`futures:${variant}`, async () =>
        prioritized(
          dhanRows(await fetchListing("dhan", indianListing("futures", variant)!)),
          FUTURES_PRIORITY,
          (r) => underlyingOf(r.symbol),
          (a, b) => underlyingOf(a.symbol).localeCompare(underlyingOf(b.symbol)),
        ),
      );
    case "watchlist":
      return Promise.resolve([]);
  }
}

export type ListState =
  | { status: "loading" }
  | { status: "ready"; rows: ListRow[] }
  /** `httpStatus` is the API's status when there was one, so the panel can name a region block. */
  | { status: "error"; error: string; httpStatus: number | null };

/** A category's rows; `attempt` retries after a failure. */
export function useCategoryRows(cat: CategoryId, variant: string, india: boolean, attempt: number): ListState {
  const [state, setState] = useState<ListState>({ status: "loading" });
  useEffect(() => {
    if (cat === "watchlist") return;
    let live = true;
    setState({ status: "loading" });
    loadCategory(cat, variant, india)
      .then((rows) => live && setState({ status: "ready", rows }))
      .catch((e: Error) => live && setState({ status: "error", error: e.message, httpStatus: e instanceof ApiError ? e.status : null }));
    return () => {
      live = false;
    };
  }, [cat, variant, india, attempt]);
  return state;
}

const toQuote = (t: Ticker): RowQuote => ({ price: t.price, changePct: t.changePending ? null : t.changePct, volume: t.quoteVolume });

/** Debounces a string key (scrolling shouldn't refetch on every row that passes). */
function useSettled(key: string, ms: number): string {
  const [settled, setSettled] = useState(key);
  useEffect(() => {
    const id = setTimeout(() => setSettled(key), ms);
    return () => clearTimeout(id);
  }, [key, ms]);
  return settled;
}

/**
 * Runs `load` now and every `ms` while `on`. A run asked for while one is in flight (the rows on
 * screen changed) waits for it instead of aborting it, so no request is lost; a failed run is
 * retried. Only unmounting aborts.
 */
function usePolling(on: boolean, key: string, ms: number, load: (signal: AbortSignal) => Promise<void>, retryable?: (err: unknown) => boolean) {
  const loadRef = useRef(load);
  loadRef.current = load;
  const refresher = useRef<Refresher | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    refresher.current = createRefresher(() => loadRef.current(ctrl.signal), { retryable });
    return () => {
      refresher.current?.stop();
      refresher.current = null;
      ctrl.abort();
    };
    // `retryable` is a stable function of the caller's module.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!on || !key) return;
    refresher.current?.run();
    const id = setInterval(() => refresher.current?.run(), ms);
    return () => clearInterval(id);
  }, [on, key, ms]);
}

export interface RowQuotes {
  /** What the rows show: the newest price and change of every row fetched. */
  quotes: ReadonlyMap<string, RowQuote>;
  /**
   * What the list is sorted and filtered by: Binance rows as fetched, Indian rows from the listing
   * snapshot (which changes at most every poll, not on every tick), so the order is steady.
   */
  orderQuotes: ReadonlyMap<string, RowQuote>;
  /** How far the listing snapshot has got (null when this list has none). */
  progress: Progress | null;
  /** The server has no snapshot for this list (older server): sort from the rows fetched, as before. */
  snapshotFailed: boolean;
  /** The server refused this visitor Indian data (signed out without the public feed). */
  refused: boolean;
}

/**
 * Prices for a list: see the module comment for what is fetched when. `visible` are the rows on
 * screen (they stream live); `prefetch` (default: the same) are the rows polled, a page around them.
 * `wantAll` asks for every Indian row too (price or change sort, Gainers/Losers): as `snapshot`,
 * the filters of the listing, when the list has one.
 */
export function useRowQuotes(
  rows: readonly ListRow[],
  visible: readonly string[],
  opts: { shown: boolean; wantAll: boolean; prefetch?: readonly string[]; snapshot?: ListingFilter | null },
): RowQuotes {
  const [quotes, setQuotes] = useState<ReadonlyMap<string, RowQuote>>(() => new Map());
  /** The non-Indian quotes only: they change the order, Indian ticks do not (the snapshot does). */
  const [binanceQuotes, setBinanceQuotes] = useState<ReadonlyMap<string, RowQuote>>(() => new Map());
  const [snap, setSnap] = useState<{ total: number; pending: number; quotes: ReadonlyMap<string, RowQuote> } | null>(null);
  const [snapshotFailed, setSnapshotFailed] = useState(false);
  const [refused, setRefused] = useState(false);
  const merge = (list: readonly Ticker[]) => {
    if (!list.length) return;
    setQuotes((prev) => {
      const next = new Map(prev);
      for (const t of list) next.set(t.symbol, toQuote(t));
      return next;
    });
    if (list.some((t) => !isIndianSymbol(t.symbol))) {
      setBinanceQuotes((prev) => {
        const next = new Map(prev);
        for (const t of list) if (!isIndianSymbol(t.symbol)) next.set(t.symbol, toQuote(t));
        return next;
      });
    }
  };
  const fail = (err: unknown) => {
    if (accessOfError(err)) setRefused(true);
  };
  /** An access refusal will not get better by asking again; anything else is retried. */
  const retryable = (err: unknown) => !accessOfError(err) && !(err instanceof DOMException && err.name === "AbortError");

  const binance = rows.filter((r) => !isIndianSymbol(r.symbol)).map((r) => r.symbol);
  const indian = rows.filter((r) => isIndianSymbol(r.symbol)).map((r) => r.symbol);
  const binanceKey = binance.join(",");
  const indianKey = indian.join(",");
  const polled = opts.prefetch ?? visible;
  const visibleIndianKey = useSettled(polled.filter(isIndianSymbol).join(","), 250);

  usePolling(opts.shown, binanceKey, BINANCE_POLL_MS, async (signal) => merge(await fetchTickersChunked(binanceKey.split(","), signal)), retryable);
  usePolling(
    opts.shown,
    visibleIndianKey,
    INDIA_POLL_MS,
    async (signal) => {
      try {
        merge(await fetchTickersChunked(visibleIndianKey.split(","), signal));
        setRefused(false);
      } catch (err) {
        fail(err);
        throw err;
      }
    },
    retryable,
  );

  // The whole listing as one snapshot, while the order or the chip depends on every value.
  const snapshotKey = opts.snapshot ? JSON.stringify(opts.snapshot) : "";
  const snapshotOn = opts.shown && opts.wantAll && !!opts.snapshot && !snapshotFailed;
  const progress = snapshotProgress(snap);
  usePolling(
    snapshotOn,
    snapshotKey,
    progress?.complete ? SNAPSHOT_POLL_MS : SNAPSHOT_FAST_MS,
    async (signal) => {
      try {
        const s = await fetchListingSnapshot("dhan", opts.snapshot!, signal);
        const next = new Map(s.rows.map((r) => [r.symbol, { price: r.price, changePct: r.changePct, volume: r.volume } satisfies RowQuote]));
        setSnap({ total: s.total, pending: s.pending, quotes: next });
        setQuotes((prev) => {
          const merged = new Map(prev);
          for (const [k, v] of next) merged.set(k, v);
          return merged;
        });
        setRefused(false);
      } catch (err) {
        // An older server has no snapshot: fall back to polling the rows in chunks.
        if (err instanceof ApiError && (err.status === 400 || err.status === 404)) setSnapshotFailed(true);
        else fail(err);
        throw err;
      }
    },
    (err) => retryable(err) && !(err instanceof ApiError && (err.status === 400 || err.status === 404)),
  );
  // Without a snapshot (an older server, a list that has none), every Indian row once a minute, as before.
  usePolling(
    opts.shown && opts.wantAll && !snapshotOn,
    indianKey,
    INDIA_ALL_POLL_MS,
    async (signal) => {
      try {
        merge(await fetchTickersChunked(indianKey.split(","), signal));
      } catch (err) {
        fail(err);
        throw err;
      }
    },
    retryable,
  );

  // The rows on screen tick live (the hub shares one upstream subscription per market).
  const streamKey = useSettled(opts.shown ? visible.slice(0, STREAM_MAX).join(",") : "", 600);
  useTickerStream(streamKey ? streamKey.split(",") : [], (t) => merge([t]));

  // With a snapshot the order ignores live Indian ticks (`quotes` is left out of the dependencies then).
  const live = snap ? null : quotes;
  const orderQuotes = useMemo(() => {
    if (!snap) return live ?? new Map<string, RowQuote>();
    const m = new Map(binanceQuotes);
    for (const [k, v] of snap.quotes) m.set(k, v);
    return m;
  }, [live, binanceQuotes, snap]);

  return { quotes, orderQuotes, progress, snapshotFailed, refused };
}
