"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fetchSymbols, searchSymbols } from "@/lib/api";
import { INDIA_FILTERS, INDIA_POPULAR, searchRowOf, type IndiaSearchRow } from "@/lib/indianData";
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
import type { SymbolInfo } from "@/lib/types";
import { useVenues } from "@/lib/useVenues";
import { US_PRIORITY } from "@/lib/marketLists";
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

/**
 * The venue behind the "India" tab (NSE, BSE and MCX through Dhan). Its ~10k-instrument listing is
 * searched on the server (GET /api/symbols?q=) instead of downloaded, and it gets its own tab rather
 * than joining the Stocks/Indices tabs, whose venues are downloaded whole.
 */
const INDIA_VENUE = "dhan";

/**
 * Asset classes the offered venues list, in tab order (the India venue has its own tab). Funds join
 * the stocks tab, named "US stocks" as in the Markets panel (Binance's TradFi share and fund
 * perpetuals; Indian equities are under India).
 */
const classesOf = (venues: readonly ExchangeInfo[]) =>
  ASSET_CLASSES.filter((c) => c.id !== "etf" && venues.some((v) => v.id !== INDIA_VENUE && (v.assetClasses.includes(c.id) || (c.id === "stock" && v.assetClasses.includes("etf")))));
const classLabel = (c: (typeof ASSET_CLASSES)[number]) => (c.id === "stock" ? "US stocks" : c.label);
/** Whether a listing row belongs on a class tab (the stocks tab also lists funds). */
const onTab = (rowClass: string, tab: AssetClass) => rowClass === tab || (tab === "stock" && rowClass === "etf");

type IndiaListing = { status: "loading" | "ready"; rows: readonly IndiaSearchRow[] } | { status: "error"; rows: readonly IndiaSearchRow[]; error: string };

/** Popular Indian markets matching a type filter ("" for all). */
const popularFor = (cls: string) => INDIA_POPULAR.filter((r) => !cls || searchRowOf({ symbol: r.symbol, assetClass: cls }).kind === r.kind);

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
  /** The India tab is open (server-side search of the Dhan listing). */
  const [india, setIndia] = useState(false);
  const [indiaClass, setIndiaClass] = useState("");
  const [indiaListing, setIndiaListing] = useState<IndiaListing>({ status: "ready", rows: INDIA_POPULAR });
  const indiaVenue = venues.find((v) => v.id === INDIA_VENUE);
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Search opens on the venue of the chart's market.
  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  const venuesRef = useRef(venues);
  venuesRef.current = venues;
  const openSearch = () => {
    const onIndia = parseSymbol(symbolRef.current).exchange === INDIA_VENUE && venuesRef.current.some((v) => v.id === INDIA_VENUE);
    setIndia(onIndia);
    setVenue(venueOf(onIndia ? "BTCUSDT" : symbolRef.current, venuesRef.current.filter((v) => v.id !== INDIA_VENUE)));
    setOpen(true);
  };

  const pickVenue = (next: Venue) => {
    setIndia(false);
    setVenue(next);
    inputRef.current?.focus();
  };

  const classes = classesOf(venues);
  /** Venues listing the selected asset class, and the market types the selected venue serves. */
  const classVenues = venues.filter((v) => v.id !== INDIA_VENUE && v.assetClasses.includes(venue.assetClass));
  const selected = venues.find((v) => v.id === venue.exchange);
  const marketTypes = MARKET_TYPES.filter((m) => selected?.markets.includes(m.id) ?? true);

  const pickClass = (assetClass: AssetClass) => {
    const listed = venues.filter((e) => e.id !== INDIA_VENUE);
    const v = listed.find((e) => e.id === venue.exchange && e.assetClasses.includes(assetClass)) ?? listed.find((e) => e.assetClasses.includes(assetClass));
    if (!v) return;
    // A secondary class of a crypto venue lives on its perpetuals (Binance's gold, silver, oil).
    const market = assetClass !== v.assetClasses[0] && v.markets.includes("perp") ? "perp" : v.markets.includes(venue.market) ? venue.market : (v.markets[0] ?? "spot");
    pickVenue({ exchange: v.id, market, assetClass });
  };

  // India tab: popular markets before typing, then a debounced server-side search.
  useEffect(() => {
    if (!open || !india) return;
    const q = query.trim();
    if (!q) {
      setIndiaListing({ status: "ready", rows: popularFor(indiaClass) });
      return;
    }
    const ctrl = new AbortController();
    setIndiaListing((cur) => ({ status: "loading", rows: cur.rows }));
    const timer = setTimeout(() => {
      searchSymbols(INDIA_VENUE, q, { assetClass: indiaClass || undefined, limit: 50, signal: ctrl.signal })
        .then((list) => {
          // Rows carry each instrument's tick size, currency and clock: keep them for the chart.
          rememberInstruments(list.map((r) => ({ ...r, id: r.symbol, tickSize: r.tickSize ?? null }) as Partial<Instrument>));
          setIndiaListing({ status: "ready", rows: list.map(searchRowOf) });
        })
        .catch((e: Error) => {
          if (!ctrl.signal.aborted) setIndiaListing({ status: "error", rows: [], error: e.message });
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, india, query, indiaClass]);

  useEffect(() => {
    if (!open || india) return;
    let live = true;
    setListing({ status: "loading" });
    loadSymbols(venue)
      .then((list) => live && setListing({ status: "ready", list }))
      .catch((e: Error) => live && setListing({ status: "error", error: e.message }));
    return () => {
      live = false;
    };
  }, [open, venue, india]);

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

  // A venue listing several classes (Binance: crypto plus commodity perpetuals) shows each on its own tab.
  const symbols = useMemo(() => {
    const list = listing.status === "ready" ? listing.list : [];
    const primary = exchangeInfo(venue.exchange).assetClasses[0] ?? "crypto";
    return list.filter((s) => onTab(s.assetClass ?? primary, venue.assetClass));
  }, [listing, venue]);

  const results = useMemo(() => {
    const q = query.trim().toUpperCase().replace("/", "");
    if (!q) {
      const info = exchangeInfo(venue.exchange);
      if (venue.assetClass === "stock") {
        // The best-known US names first (as the Markets panel orders them).
        const rank = (s: SymbolInfo) => (US_PRIORITY.includes(s.baseAsset) ? US_PRIORITY.indexOf(s.baseAsset) : US_PRIORITY.length);
        return [...symbols].sort((x, y) => rank(x) - rank(y)).slice(0, 8);
      }
      if (venue.assetClass !== (info.assetClasses[0] ?? "crypto")) return symbols.slice(0, 8);
      // Non-crypto venues have no popular pairs of ours: show the start of their own listing.
      if (!info.assetClasses.includes("crypto") || !info.defaultQuote) return symbols.slice(0, 8);
      const byId = new Map(symbols.map((s) => [s.symbol, s]));
      return POPULAR_BASES.map((base) => qualify({ exchange: venue.exchange, market: venue.market, symbol: `${base}${info.defaultQuote}` }))
        .filter((id) => byId.size === 0 || byId.has(id))
        .map((id) => byId.get(id) ?? { symbol: id, baseAsset: splitPair(id).base, quoteAsset: info.defaultQuote });
    }
    const pair = (s: SymbolInfo) => parseSymbol(s.symbol).symbol;
    const starts = symbols.filter((s) => s.baseAsset.startsWith(q) || pair(s).startsWith(q));
    const contains = symbols.filter((s) => !starts.includes(s) && (pair(s).includes(q) || !!s.name?.toUpperCase().includes(q)));
    return [...starts, ...contains].slice(0, 50);
  }, [query, symbols, venue]);

  useEffect(() => setActive(0), [query, venue, india, indiaClass]);

  const listboxId = useId();
  const optionId = (i: number) => `${listboxId}-opt-${i}`;
  /** What the keyboard moves through: the India rows on that tab, the venue's listing otherwise. */
  const options: readonly { symbol: string }[] = india ? indiaListing.rows : results;
  const showOptions = india ? options.length > 0 : listing.status !== "error" && results.length > 0;
  useEffect(() => {
    if (open) document.getElementById(`${listboxId}-opt-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, open, listboxId]);
  const shownStatus = india ? indiaListing.status : listing.status;
  const announcement =
    shownStatus === "error" ? "" : shownStatus === "loading" && options.length === 0 ? "Loading symbols" : `${options.length} result${options.length === 1 ? "" : "s"}`;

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
          {/* An Indian market is named on its own (NIFTY, not NIFTYINR). */}
          {parseSymbol(symbol).exchange === INDIA_VENUE ? "" : shown.quote}
        </span>
        <MarketBadges symbol={symbol} />
      </button>
      {open && (
        <div className={`dropdown search-dropdown ${styles.panel}`} role="dialog" aria-label="Symbol search">
          <input
            ref={inputRef}
            className="search-input"
            placeholder={india ? "Search e.g. NIFTY, RELIANCE…" : venue.assetClass === "crypto" ? "Search e.g. BTC, ETH…" : "Search symbols…"}
            aria-label="Search symbols"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showOptions}
            aria-controls={listboxId}
            aria-activedescendant={showOptions && options[active] ? optionId(active) : undefined}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, options.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter" && options[active]) {
                choose(options[active].symbol);
              } else if (e.key === "Escape") {
                setOpen(false);
              }
            }}
          />
          {/* Asset-class tabs come from what the server serves; a single class needs no tabs. */}
          {(classes.length > 1 || indiaVenue) && (
            <div className={styles.classes} role="group" aria-label="Asset class">
              {classes.map((c) => (
                <button
                  key={c.id}
                  aria-pressed={!india && venue.assetClass === c.id}
                  className={`${styles.classTab} ${!india && venue.assetClass === c.id ? styles.classOn : ""}`}
                  onClick={() => pickClass(c.id)}
                >
                  {classLabel(c)}
                </button>
              ))}
              {indiaVenue && (
                <button
                  aria-pressed={india}
                  className={`${styles.classTab} ${india ? styles.classOn : ""}`}
                  title="NSE, BSE and MCX: indices, stocks, ETFs and futures"
                  onClick={() => {
                    setIndia(true);
                    inputRef.current?.focus();
                  }}
                >
                  India
                </button>
              )}
            </div>
          )}
          {india && (
            <div className={styles.venues}>
              <div className="seg" role="group" aria-label="Instrument type">
                {INDIA_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    className={indiaClass === f.id ? "on" : ""}
                    aria-pressed={indiaClass === f.id}
                    onClick={() => {
                      setIndiaClass(f.id);
                      inputRef.current?.focus();
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className={styles.venues} hidden={india}>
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
            {/* Spot / Perp only for a venue's own class: its secondary classes (US stocks, commodities) are perpetuals only. */}
            {marketTypes.length > 1 && venue.assetClass === (selected?.assetClasses[0] ?? "crypto") && (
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
            {india ? (
              <IndiaResults
                listing={indiaListing}
                query={query}
                active={active}
                optionId={optionId}
                listboxId={listboxId}
                watchlist={watchlist}
                setActive={setActive}
                choose={choose}
                onToggleWatch={onToggleWatch}
              />
            ) : (
            <>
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
                    {/* One line: symbol and name shrink with an ellipsis; the badges keep their size. */}
                    <span className="search-sym" title={s.name ? `${s.baseAsset}/${s.quoteAsset} · ${s.name}` : undefined}>
                      <span className="search-base">{s.baseAsset}</span>
                      <span className="search-quote">/{s.quoteAsset}</span>
                      {s.name ? <span className="search-name"> · {s.name}</span> : null}
                    </span>
                    <MarketBadges symbol={s.symbol} />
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
            </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** The India tab's rows: symbol and name, then listing exchange and type badges. */
function IndiaResults(p: {
  listing: IndiaListing;
  query: string;
  active: number;
  optionId: (i: number) => string;
  listboxId: string;
  watchlist: string[];
  setActive: (i: number) => void;
  choose: (s: string) => void;
  onToggleWatch: (s: string) => void;
}) {
  const { listing, query } = p;
  const rows = listing.rows;
  return (
    <>
      {!query && <div className="search-section">Popular in India</div>}
      {listing.status === "error" && <div className="search-empty">Couldn&apos;t search Indian markets: {listing.error}</div>}
      {listing.status === "loading" && rows.length === 0 && (
        <div className="search-row" aria-hidden>
          <span className="skeleton skeleton-text" style={{ width: 160 }} />
        </div>
      )}
      {listing.status === "ready" && rows.length === 0 && <div className="search-empty">{query ? "No Indian market matches" : "Type a name or symbol"}</div>}
      <div
        role="listbox"
        id={p.listboxId}
        aria-label={query ? "Matching Indian markets" : "Popular Indian markets"}
        hidden={rows.length === 0}
        aria-busy={listing.status === "loading" || undefined}
      >
        {rows.map((r, i) => {
          const watched = p.watchlist.includes(r.symbol);
          const code = r.symbol.replace(/^DHAN:/, "");
          return (
            <div
              key={r.symbol}
              id={p.optionId(i)}
              role="option"
              aria-selected={i === p.active}
              aria-label={`${code}, ${r.name}, ${r.listing} ${r.kind}`}
              className={`search-row ${styles.indiaRow} ${i === p.active ? "active" : ""}`}
              onMouseEnter={() => p.setActive(i)}
              onClick={() => p.choose(r.symbol)}
            >
              <span className={styles.indiaText}>
                <span className="search-base">{code}</span>
                <small className={styles.indiaName}>{r.name}</small>
              </span>
              <span className={styles.indiaBadges}>
                <span className="badge">{r.listing}</span>
                <span className="badge">{r.kind}</span>
              </span>
              <button
                className={`star ${watched ? "on" : ""}`}
                title={watched ? "Remove from watchlist" : "Add to watchlist"}
                aria-label={`${watched ? "Remove" : "Add"} ${r.symbol} ${watched ? "from" : "to"} watchlist`}
                aria-pressed={watched}
                onClick={(e) => {
                  e.stopPropagation();
                  p.onToggleWatch(r.symbol);
                }}
              >
                {watched ? "★" : "☆"}
              </button>
            </div>
          );
        })}
      </div>
    </>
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
