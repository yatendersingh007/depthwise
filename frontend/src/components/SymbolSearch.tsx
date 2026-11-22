"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fetchSymbols } from "@/lib/api";
import { EXCHANGES, MARKET_TYPES, parseSymbol, qualify, splitPair, type ExchangeId, type MarketType } from "@/lib/markets";
import { useSearchExtras } from "@/lib/registry";
import type { SymbolInfo } from "@/lib/types";
import MarketBadges from "./MarketBadges";
import styles from "./SymbolSearch.module.css";

interface Props {
  symbol: string;
  watchlist: string[];
  onSelect: (symbol: string) => void;
  onToggleWatch: (symbol: string) => void;
}

const POPULAR = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "AVAXUSDT"];

interface Venue {
  exchange: ExchangeId;
  market: MarketType;
}

/** The venue search opens on: the chart's own, or Binance when that venue is not offered in this build. */
function venueOf(id: string): Venue {
  const { exchange, market } = parseSymbol(id);
  return { exchange: EXCHANGES.some((e) => e.id === exchange) ? exchange : "binance", market };
}

type Listing = { status: "loading" } | { status: "ready"; list: SymbolInfo[] } | { status: "error"; error: string };

/** One symbol list per venue for the page's lifetime; failed loads retry next time. */
const symbolCache = new Map<string, Promise<SymbolInfo[]>>();
function loadSymbols({ exchange, market }: Venue) {
  const key = `${exchange}:${market}`;
  let p = symbolCache.get(key);
  if (!p) {
    p = fetchSymbols("USDT", exchange, market);
    p.catch(() => symbolCache.delete(key));
    symbolCache.set(key, p);
  }
  return p;
}

export default function SymbolSearch({ symbol, watchlist, onSelect, onToggleWatch }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [venue, setVenue] = useState<Venue>(() => venueOf(symbol));
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Rows features add below the results (e.g. widget-only markets); see registerSearchExtra.
  const extras = useSearchExtras();

  // Search opens on the venue of the chart's market.
  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  const openSearch = () => {
    setVenue(venueOf(symbolRef.current));
    setOpen(true);
  };

  const pickVenue = (next: Venue) => {
    setVenue(next);
    inputRef.current?.focus();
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
      const byId = new Map(symbols.map((s) => [s.symbol, s]));
      return POPULAR.map((pair) => qualify({ ...venue, symbol: pair }))
        .filter((id) => byId.size === 0 || byId.has(id))
        .map((id) => byId.get(id) ?? { symbol: id, baseAsset: splitPair(id).base, quoteAsset: "USDT" });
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

  const current = splitPair(symbol);

  return (
    <div className="symbol-search" ref={rootRef}>
      <button className="symbol-btn" onClick={() => (open ? setOpen(false) : openSearch())} title="Search symbol (Ctrl+K)" aria-haspopup="dialog" aria-expanded={open}>
        <SearchIcon />
        <span>
          {current.base}
          {current.quote}
        </span>
        <MarketBadges symbol={symbol} />
      </button>
      {open && (
        <div className="dropdown search-dropdown" role="dialog" aria-label="Symbol search">
          <input
            ref={inputRef}
            className="search-input"
            placeholder="Search e.g. BTC, ETHUSDT…"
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
          <div className={styles.venues}>
            {/* One licensed venue in production builds: an exchange picker with one choice is noise. */}
            {EXCHANGES.length > 1 && (
              <div className="seg" role="group" aria-label="Exchange">
                {EXCHANGES.map((ex) => (
                  <button key={ex.id} className={venue.exchange === ex.id ? "on" : ""} aria-pressed={venue.exchange === ex.id} onClick={() => pickVenue({ ...venue, exchange: ex.id })}>
                    {ex.label}
                  </button>
                ))}
              </div>
            )}
            <div className="seg" role="group" aria-label="Market">
              {MARKET_TYPES.map((m) => (
                <button key={m.id} className={venue.market === m.id ? "on" : ""} aria-pressed={venue.market === m.id} onClick={() => pickVenue({ ...venue, market: m.id })}>
                  {m.label}
                </button>
              ))}
            </div>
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
