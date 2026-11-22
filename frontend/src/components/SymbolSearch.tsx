"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fetchSymbols } from "@/lib/api";
import {
  ASSET_CLASSES,
  exchangeInfo,
  MARKET_TYPES,
  parseSymbol,
  qualify,
  rememberInstruments,
  splitPair,
  type AssetClass,
  type ExchangeId,
  type ExchangeInfo,
  type Instrument,
  type MarketType,
} from "@/lib/markets";
import { useSearchExtras } from "@/lib/registry";
import type { SymbolInfo } from "@/lib/types";
import { useVenues } from "@/lib/useVenues";
import MarketBadges from "./MarketBadges";
import styles from "./SymbolSearch.module.css";

interface Props {
  symbol: string;
  watchlist: string[];
  onSelect: (symbol: string) => void;
  onToggleWatch: (symbol: string) => void;
}

/** Most-watched crypto bases (data plan section 2); paired with the venue's default quote. */
const POPULAR_BASES = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX"];

interface Venue {
  exchange: ExchangeId;
  market: MarketType;
  assetClass: AssetClass;
}

/** The venue search opens on: the chart's own, or the first offered one when that venue is not served. */
function venueOf(id: string, venues: readonly ExchangeInfo[]): Venue {
  const { exchange, market } = parseSymbol(id);
  const v = venues.find((e) => e.id === exchange) ?? venues[0];
  if (!v) return { exchange: "binance", market: "spot", assetClass: "crypto" };
  return { exchange: v.id, market: v.markets.includes(market) ? market : (v.markets[0] ?? "spot"), assetClass: v.assetClasses[0] ?? "crypto" };
}

/** Asset classes the offered venues list, in tab order. */
const classesOf = (venues: readonly ExchangeInfo[]) => ASSET_CLASSES.filter((c) => venues.some((v) => v.assetClasses.includes(c.id)));

type Listing = { status: "loading" } | { status: "ready"; list: SymbolInfo[] } | { status: "error"; error: string };

/**
 * One symbol list per venue for the page's lifetime; failed loads retry next time. Crypto venues
 * list their default quote only (USDT pairs on Binance); other venues list everything.
 */
const symbolCache = new Map<string, Promise<SymbolInfo[]>>();
function loadSymbols({ exchange, market }: Venue) {
  const key = `${exchange}:${market}`;
  let p = symbolCache.get(key);
  if (!p) {
    const info = exchangeInfo(exchange);
    const quote = info.assetClasses.includes("crypto") && info.defaultQuote ? info.defaultQuote : undefined;
    p = fetchSymbols(quote, exchange, market).then((list) => {
      // Listings carry each instrument's tick size, currency and clock: keep them for the chart.
      rememberInstruments(list.map((s) => ({ ...s, id: s.symbol, tickSize: s.tickSize ?? null }) as Partial<Instrument>));
      return list;
    });
    p.catch(() => symbolCache.delete(key));
    symbolCache.set(key, p);
  }
  return p;
}

export default function SymbolSearch({ symbol, watchlist, onSelect, onToggleWatch }: Props) {
  const venues = useVenues();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [venue, setVenue] = useState<Venue>(() => venueOf(symbol, venues));
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Rows features add below the results (e.g. widget-only markets); see registerSearchExtra.
  const extras = useSearchExtras();

  // Search opens on the venue of the chart's market.
  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  const venuesRef = useRef(venues);
  venuesRef.current = venues;
  const openSearch = () => {
    setVenue(venueOf(symbolRef.current, venuesRef.current));
    setOpen(true);
  };

  const pickVenue = (next: Venue) => {
    setVenue(next);
    inputRef.current?.focus();
  };

  const classes = classesOf(venues);
  /** Venues listing the selected asset class, and the market types the selected venue serves. */
  const classVenues = venues.filter((v) => v.assetClasses.includes(venue.assetClass));
  const selected = venues.find((v) => v.id === venue.exchange);
  const marketTypes = MARKET_TYPES.filter((m) => selected?.markets.includes(m.id) ?? true);

  const pickClass = (assetClass: AssetClass) => {
    const v = venues.find((e) => e.id === venue.exchange && e.assetClasses.includes(assetClass)) ?? venues.find((e) => e.assetClasses.includes(assetClass));
    if (v) pickVenue({ exchange: v.id, market: v.markets.includes(venue.market) ? venue.market : (v.markets[0] ?? "spot"), assetClass });
  };

  useEffect(() => {
    if (!open) return;
    let live = true;
    setListing({ status: "loading" });
    loadSymbols(venue)
      .then((list) => live && setListing({ status: "ready", list }))
      .catch((e: Error) => live && setListing({ status: "error", error: e.message }));
    return () => {
      live = false;
    };
  }, [open, venue]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Ctrl/Cmd+K opens search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const symbols = useMemo(() => (listing.status === "ready" ? listing.list : []), [listing]);

  const results = useMemo(() => {
    const q = query.trim().toUpperCase().replace("/", "");
    if (!q) {
      const info = exchangeInfo(venue.exchange);
      // Non-crypto venues have no popular pairs of ours: show the start of their own listing.
      if (!info.assetClasses.includes("crypto") || !info.defaultQuote) return symbols.slice(0, 8);
      const byId = new Map(symbols.map((s) => [s.symbol, s]));
      return POPULAR_BASES.map((base) => qualify({ exchange: venue.exchange, market: venue.market, symbol: `${base}${info.defaultQuote}` }))
        .filter((id) => byId.size === 0 || byId.has(id))
        .map((id) => byId.get(id) ?? { symbol: id, baseAsset: splitPair(id).base, quoteAsset: info.defaultQuote });
    }
    const pair = (s: SymbolInfo) => parseSymbol(s.symbol).symbol;
    const starts = symbols.filter((s) => s.baseAsset.startsWith(q) || pair(s).startsWith(q));
    const contains = symbols.filter((s) => !starts.includes(s) && pair(s).includes(q));
    return [...starts, ...contains].slice(0, 50);
  }, [query, symbols, venue]);

  useEffect(() => setActive(0), [query, venue]);

  const listboxId = useId();
  const optionId = (i: number) => `${listboxId}-opt-${i}`;
  const showOptions = listing.status !== "error" && results.length > 0;
  useEffect(() => {
    if (open) document.getElementById(`${listboxId}-opt-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, open, listboxId]);
  const announcement =
    listing.status === "error" ? "" : listing.status === "loading" && results.length === 0 ? "Loading symbols" : `${results.length} result${results.length === 1 ? "" : "s"}`;

  const choose = (s: string) => {
    onSelect(s);
    setOpen(false);
    setQuery("");
  };

  const shown = splitPair(symbol);

  return (
    <div className="symbol-search" ref={rootRef}>
      <button className="symbol-btn" onClick={() => (open ? setOpen(false) : openSearch())} title="Search symbol (Ctrl+K)" aria-haspopup="dialog" aria-expanded={open}>
        <SearchIcon />
        <span>
          {shown.base}
          {shown.quote}
        </span>
        <MarketBadges symbol={symbol} />
      </button>
      {open && (
        <div className="dropdown search-dropdown" role="dialog" aria-label="Symbol search">
          <input
            ref={inputRef}
            className="search-input"
            placeholder={venue.assetClass === "crypto" ? "Search e.g. BTC, ETH…" : "Search symbols…"}
            aria-label="Search symbols"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showOptions}
            aria-controls={listboxId}
            aria-activedescendant={showOptions && results[active] ? optionId(active) : undefined}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter" && results[active]) {
                choose(results[active].symbol);
              } else if (e.key === "Escape") {
                setOpen(false);
              }
            }}
          />
          {/* Asset-class tabs come from what the server serves; a single class needs no tabs. */}
          {classes.length > 1 && (
            <div className={styles.classes} role="group" aria-label="Asset class">
              {classes.map((c) => (
                <button
                  key={c.id}
                  aria-pressed={venue.assetClass === c.id}
                  className={`${styles.classTab} ${venue.assetClass === c.id ? styles.classOn : ""}`}
                  onClick={() => pickClass(c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}
          <div className={styles.venues}>
            {/* One licensed venue in production builds: an exchange picker with one choice is noise. */}
            {classVenues.length > 1 && (
              <div className="seg" role="group" aria-label="Exchange">
                {classVenues.map((ex) => (
                  <button
                    key={ex.id}
                    className={venue.exchange === ex.id ? "on" : ""}
                    aria-pressed={venue.exchange === ex.id}
                    onClick={() => pickVenue({ ...venue, exchange: ex.id, market: ex.markets.includes(venue.market) ? venue.market : (ex.markets[0] ?? "spot") })}
                  >
                    {ex.label}
                  </button>
                ))}
              </div>
            )}
            {marketTypes.length > 1 && (
              <div className="seg" role="group" aria-label="Market">
                {marketTypes.map((m) => (
                  <button key={m.id} className={venue.market === m.id ? "on" : ""} aria-pressed={venue.market === m.id} onClick={() => pickVenue({ ...venue, market: m.id })}>
                    {m.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <span className="sr-only" aria-live="polite">
            {announcement}
          </span>
          <div className="search-results">
            {!query && listing.status !== "error" && <div className="search-section">Popular</div>}
            {listing.status === "loading" &&
              results.length === 0 &&
              Array.from({ length: 5 }, (_, i) => (
                <div key={i} className="search-row" aria-hidden>
                  <span className="skeleton skeleton-text" style={{ width: 120 }} />
                </div>
              ))}
            {listing.status === "error" && <div className="search-empty">Couldn&apos;t load symbols: {listing.error}</div>}
            {listing.status === "ready" && results.length === 0 && <div className="search-empty">No matches in this market</div>}
            <div role="listbox" id={listboxId} aria-label={query ? "Matching symbols" : "Popular symbols"} hidden={!showOptions}>
              {results.map((s, i) => {
                const watched = watchlist.includes(s.symbol);
                return (
                  <div
                    key={s.symbol}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    className={`search-row ${i === active ? "active" : ""}`}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(s.symbol)}
                  >
                    <span className="search-base">{s.baseAsset}</span>
                    <span className="search-quote">
                      /{s.quoteAsset}
                      <MarketBadges symbol={s.symbol} />
                    </span>
                    <button
                      className={`star ${watched ? "on" : ""}`}
                      title={watched ? "Remove from watchlist" : "Add to watchlist"}
                      aria-label={`${watched ? "Remove" : "Add"} ${s.symbol} ${watched ? "from" : "to"} watchlist`}
                      aria-pressed={watched}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleWatch(s.symbol);
                      }}
                    >
                      {watched ? "★" : "☆"}
                    </button>
                  </div>
                );
              })}
            </div>
            {extras.map((x) => (
              <x.component key={x.id} query={query} close={() => setOpen(false)} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}
