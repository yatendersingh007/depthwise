"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, fetchListing, fetchSymbols, fetchTickersChunked, type ListingRow } from "@/lib/api";
import { accessOfError, isIndianSymbol } from "@/lib/indianData";
import {
  BINANCE_COMMODITY_PRIORITY,
  binanceRow,
  CRYPTO_PRIORITY,
  dhanRow,
  FUTURES_PRIORITY,
  INDEX_PRIORITY,
  MCX_PRIORITY,
  NIFTY50,
  prioritized,
  underlyingOf,
  US_PRIORITY,
  type CategoryId,
  type ListRow,
  type RowQuote,
} from "@/lib/marketLists";
import { rememberInstruments, type Instrument } from "@/lib/markets";
import type { SymbolInfo, Ticker } from "@/lib/types";
import { useTickerStream } from "@/hooks/useMarketSocket";

/**
 * Data behind the Markets panel: each category's rows (loaded once per page and kept), and prices
 * for them. Prices are fetched in batches, never per row:
 *   - Binance rows (crypto, US stocks, Binance commodities): the whole list every 15 s while shown
 *     (the server answers big batches from one cached all-market 24h ticker call).
 *   - Indian rows: only the rows on screen, every 5 s while shown (the server merges every
 *     visitor's rows into one cached Dhan quote call per <=1000 instruments), plus the whole list
 *     once a minute while a price or change sort, or the Gainers/Losers chip, needs every value.
 *   - The rows on screen also stream over the socket (at most STREAM_MAX), so they tick live.
 */

const BINANCE_POLL_MS = 15_000;
const INDIA_POLL_MS = 5_000;
const INDIA_ALL_POLL_MS = 60_000;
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
        const [perps, mcx] = await Promise.all([binanceListing("perp"), india ? fetchListing("dhan", { listing: "MCX", contract: "future" }) : Promise.resolve([])]);
        const binance = prioritized(perps.filter((s) => s.assetClass === "commodity").map(binanceRow), BINANCE_COMMODITY_PRIORITY);
        const indian = prioritized(dhanRows(mcx), MCX_PRIORITY, (r) => underlyingOf(r.symbol), (a, b) => underlyingOf(a.symbol).localeCompare(underlyingOf(b.symbol)));
        return [...binance, ...indian];
      });
    case "indices":
      return once("indices", async () => prioritized(dhanRows(await fetchListing("dhan", { assetClass: "index", contract: "none" })), INDEX_PRIORITY, plain));
    case "india":
      return once(`india:${variant}`, async () =>
        prioritized(dhanRows(await fetchListing("dhan", { assetClass: "stock,etf", listing: variant === "BSE" ? "BSE" : "NSE", contract: "none" })), NIFTY50),
      );
    case "futures":
      return once(`futures:${variant}`, async () =>
        prioritized(
          dhanRows(await fetchListing("dhan", { assetClass: "index,stock", listing: variant === "BSE" ? "BSE" : "NSE", contract: "future" })),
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

/** Runs `load` now and every `ms` while `on`, aborting the previous run on change or unmount. */
function usePolling(on: boolean, key: string, ms: number, load: (signal: AbortSignal) => Promise<void>) {
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!on || !key) return;
    let ctrl = new AbortController();
    const run = () => {
      ctrl.abort();
      ctrl = new AbortController();
      void loadRef.current(ctrl.signal).catch(() => {});
    };
    run();
    const id = setInterval(run, ms);
    return () => {
      clearInterval(id);
      ctrl.abort();
    };
  }, [on, key, ms]);
}

export interface RowQuotes {
  quotes: ReadonlyMap<string, RowQuote>;
  /** The server refused this visitor Indian data (signed out without the public feed). */
  refused: boolean;
}

/**
 * Prices for a list: see the module comment for what is fetched when. `visible` are the rows on
 * screen; `wantAll` asks for every Indian row too (price or change sort, Gainers/Losers).
 */
export function useRowQuotes(rows: readonly ListRow[], visible: readonly string[], opts: { shown: boolean; wantAll: boolean }): RowQuotes {
  const [quotes, setQuotes] = useState<ReadonlyMap<string, RowQuote>>(() => new Map());
  const [refused, setRefused] = useState(false);
  const merge = (list: readonly Ticker[]) => {
    if (!list.length) return;
    setQuotes((prev) => {
      const next = new Map(prev);
      for (const t of list) next.set(t.symbol, toQuote(t));
      return next;
    });
  };
  const fail = (err: unknown) => {
    if (accessOfError(err)) setRefused(true);
  };

  const binance = rows.filter((r) => !isIndianSymbol(r.symbol)).map((r) => r.symbol);
  const indian = rows.filter((r) => isIndianSymbol(r.symbol)).map((r) => r.symbol);
  const binanceKey = binance.join(",");
  const indianKey = indian.join(",");
  const visibleIndianKey = useSettled(visible.filter(isIndianSymbol).join(","), 250);

  usePolling(opts.shown, binanceKey, BINANCE_POLL_MS, async (signal) => merge(await fetchTickersChunked(binanceKey.split(","), signal)));
  usePolling(opts.shown, visibleIndianKey, INDIA_POLL_MS, async (signal) => {
    try {
      merge(await fetchTickersChunked(visibleIndianKey.split(","), signal));
      setRefused(false);
    } catch (err) {
      fail(err);
    }
  });
  usePolling(opts.shown && opts.wantAll, indianKey, INDIA_ALL_POLL_MS, async (signal) => {
    try {
      merge(await fetchTickersChunked(indianKey.split(","), signal));
    } catch (err) {
      fail(err);
    }
  });

  // The rows on screen tick live (the hub shares one upstream subscription per market).
  const streamKey = useSettled(opts.shown ? visible.slice(0, STREAM_MAX).join(",") : "", 600);
  useTickerStream(streamKey ? streamKey.split(",") : [], (t) => merge([t]));

  return { quotes, refused };
}
