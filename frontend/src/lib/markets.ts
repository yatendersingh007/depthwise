import { API_URL } from "./api";
import { calendarFor, calendarIdFor, getCalendar, isOpen, type CalendarId } from "./calendar";
import { decimalsOf, formatPrice, precisionFor } from "./format";
import { INTERVAL_SECONDS, TIMEFRAMES, type Interval } from "./types";

/**
 * Market ids. A symbol string is the venue-qualified id the backend uses:
 * plain for Binance spot ("BTCUSDT"), otherwise "PREFIX:SYMBOL" with a ".P"
 * suffix for linear perpetuals ("BYBIT:BTCUSDT", "OKX:ETHUSDT.P"). Symbols may
 * hold dots, dashes, underscores and ampersands for markets that use them
 * ("NSE:M&M", "NYSE:BRK.B"). Every component can keep treating symbols as
 * opaque strings.
 *
 * The venue list comes from the server (GET /api/markets/exchanges, data-step-1): which providers
 * it serves, their prefixes, asset classes, clocks and credit lines. The built-in list below is
 * only the first paint and the fallback while that request is in flight or failing.
 */

/** Asset classes, in symbol-search tab order, with our own labels. Mirrors the backend's ASSET_CLASSES. */
export const ASSET_CLASSES = [
  { id: "crypto", label: "Crypto" },
  { id: "stock", label: "Stocks" },
  { id: "etf", label: "Funds" },
  { id: "index", label: "Indices" },
  { id: "fx", label: "Currencies" },
  { id: "commodity", label: "Commodities" },
  { id: "rates", label: "Rates" },
] as const;

export type AssetClass = (typeof ASSET_CLASSES)[number]["id"];
const isAssetClass = (v: unknown): v is AssetClass => typeof v === "string" && ASSET_CLASSES.some((c) => c.id === v);

export const MARKET_TYPES = [
  { id: "spot", label: "Spot" },
  { id: "perp", label: "Perp" },
] as const;

export type MarketType = (typeof MARKET_TYPES)[number]["id"];

/** A provider id from the server's registry (lower case, e.g. "binance"). */
export type ExchangeId = string;

/** One data provider as the client renders it. */
export interface ExchangeInfo {
  id: ExchangeId;
  label: string;
  /** Symbol prefix ("BINANCE" in BINANCE:BTCUSDT.P). */
  short: string;
  /** False when the venue's terms allow personal or non-commercial use only. */
  commercialUse: boolean;
  /** The credit line its data must carry. */
  attribution: { text: string; url: string };
  assetClasses: readonly AssetClass[];
  markets: readonly MarketType[];
  /** Exchange time zone (IANA) its charts are shown in. */
  timezone: string;
  calendarId: CalendarId;
  /** Quote asset or currency its symbol search opens on. */
  defaultQuote: string;
  feed: Feed;
  delaySec: number;
  /** The feed is the signed-in user's own (e.g. their broker login). */
  perUser: boolean;
  /**
   * Its data may be shown only on the requester's own charts, watchlists and order book (a broker
   * feed licensed to one account holder): no paper trading, live trading, alerts, AI analyst,
   * screener, order flow, trade tape or cross-venue aggregates.
   */
  chartsOnly: boolean;
  /** Bar intervals the venue serves; null when it serves every one in TIMEFRAMES. */
  intervals: readonly Interval[] | null;
}

const cryptoVenue = (id: string, label: string, commercialUse: boolean, attribution: ExchangeInfo["attribution"]): ExchangeInfo => ({
  id,
  label,
  short: id.toUpperCase(),
  commercialUse,
  attribution,
  assetClasses: ["crypto"],
  markets: ["spot", "perp"],
  timezone: "UTC",
  calendarId: "24x7",
  defaultQuote: "USDT",
  feed: "live",
  delaySec: 0,
  perUser: false,
  chartsOnly: false,
  intervals: null,
});

/**
 * The venues built into the backend, mirroring backend/src/exchanges/registry.ts. `commercialUse`
 * is false for Bybit and OKX (personal, non-commercial terms): they are offered only when
 * NEXT_PUBLIC_ENABLE_NONCOMMERCIAL_VENUES is set for a local development build, to match the
 * backend's ENABLE_NONCOMMERCIAL_VENUES gate, and only until the server's own list arrives.
 */
export const ALL_EXCHANGES: readonly ExchangeInfo[] = [
  cryptoVenue("binance", "Binance", true, { text: "Binance public market data", url: "https://developers.binance.com/docs/binance-spot-api-docs" }),
  cryptoVenue("bybit", "Bybit", false, { text: "Bybit public market data", url: "https://bybit-exchange.github.io/docs/" }),
  cryptoVenue("okx", "OKX", false, { text: "OKX public market data", url: "https://www.okx.com/docs-v5/en/" }),
];

const truthy = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true";

/** Dhan's bar intervals (backend/src/brokers/dhan/history.ts DHAN_INTERVALS): 3m, 30m, 2h and 4h are built server-side, aligned to the session. */
export const DHAN_INTERVALS: readonly Interval[] = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w", "1M"];

/**
 * Broker venues the client can name before the server's list arrives, so their ids parse, are not
 * mistaken for unserved symbols and are gated as charts-only from the first paint. They are never
 * offered (search, fallback list) until the server lists them. Mirrors backend DHAN_PROVIDER.
 */
export const BROKER_VENUES: readonly ExchangeInfo[] = [
  {
    id: "dhan",
    label: "Dhan",
    short: "DHAN",
    commercialUse: true,
    attribution: { text: "NSE, BSE and MCX data via Dhan", url: "https://dhanhq.co/docs/v2/" },
    assetClasses: ["index", "stock", "etf", "commodity"],
    markets: ["spot"],
    timezone: "Asia/Kolkata",
    calendarId: "XNSE",
    defaultQuote: "INR",
    feed: "live",
    delaySec: 0,
    perUser: true,
    chartsOnly: true,
    intervals: DHAN_INTERVALS,
  },
];

/** Development builds only: also offer the non-commercial venues (Bybit, OKX). Off by default. */
export const NONCOMMERCIAL_VENUES_ENABLED = truthy(process.env.NEXT_PUBLIC_ENABLE_NONCOMMERCIAL_VENUES);

/** The built-in venues a build offers before the server answers: licensed ones, plus non-commercial ones when the flag is on. */
export const exchangesFor = (noncommercial: boolean): readonly ExchangeInfo[] => ALL_EXCHANGES.filter((e) => e.commercialUse || noncommercial);

/** The build's fallback venue list (first paint, offline). Live code reads getVenues(). */
export const EXCHANGES: readonly ExchangeInfo[] = exchangesFor(NONCOMMERCIAL_VENUES_ENABLED);

// ---- Live venue list (GET /api/markets/exchanges) ------------------------------------------------

/** One row of /api/markets/exchanges (one per venue and market). */
export interface ExchangeRow {
  exchange: string;
  market: string;
  label?: string;
  attribution?: { text: string; url: string };
  feed?: string;
  delaySec?: number;
  provider?: {
    label?: string;
    prefix?: string;
    commercialUse?: boolean;
    assetClasses?: string[];
    timezone?: string;
    calendarId?: string;
    defaultQuote?: string;
    perUser?: boolean;
    chartsOnly?: boolean;
  };
  intervals?: string[];
}

const FEED_IDS: readonly Feed[] = ["live", "delayed", "eod", "daily_ref", "closed"];
const CALENDAR_IDS: readonly CalendarId[] = ["24x7", "FX", "XNSE", "XBOM", "XNYS", "XNAS"];

/** Builds the venue list from /exchanges rows, in the server's order. Malformed rows are skipped. */
export function venuesFromRows(rows: unknown): ExchangeInfo[] {
  if (!Array.isArray(rows)) return [];
  const out = new Map<string, ExchangeInfo>();
  for (const raw of rows as ExchangeRow[]) {
    if (!raw || typeof raw.exchange !== "string" || (raw.market !== "spot" && raw.market !== "perp")) continue;
    const id = raw.exchange.toLowerCase();
    const prev = out.get(id);
    if (prev) {
      if (!prev.markets.includes(raw.market)) out.set(id, { ...prev, markets: [...prev.markets, raw.market] });
      continue;
    }
    const base = ALL_EXCHANGES.find((e) => e.id === id) ?? BROKER_VENUES.find((e) => e.id === id);
    const p = raw.provider ?? {};
    const classes = (p.assetClasses ?? []).filter(isAssetClass);
    out.set(id, {
      id,
      label: p.label ?? base?.label ?? id.toUpperCase(),
      short: (p.prefix ?? base?.short ?? id).toUpperCase(),
      commercialUse: p.commercialUse ?? base?.commercialUse ?? true,
      attribution: raw.attribution ?? base?.attribution ?? { text: `${p.label ?? id} market data`, url: "" },
      assetClasses: classes.length ? classes : (base?.assetClasses ?? ["crypto"]),
      markets: [raw.market],
      timezone: p.timezone ?? base?.timezone ?? "UTC",
      calendarId: CALENDAR_IDS.includes(p.calendarId as CalendarId) ? (p.calendarId as CalendarId) : (base?.calendarId ?? "24x7"),
      defaultQuote: p.defaultQuote ?? base?.defaultQuote ?? "",
      feed: FEED_IDS.includes(raw.feed as Feed) ? (raw.feed as Feed) : "live",
      delaySec: typeof raw.delaySec === "number" ? raw.delaySec : 0,
      perUser: p.perUser === true,
      chartsOnly: p.chartsOnly ?? base?.chartsOnly ?? false,
      intervals: intervalList(raw.intervals) ?? base?.intervals ?? null,
    });
  }
  return [...out.values()];
}

/** The known intervals of a row, in TIMEFRAMES order; null when the row lists none. */
function intervalList(raw: unknown): Interval[] | null {
  if (!Array.isArray(raw)) return null;
  const list = TIMEFRAMES.map((t) => t.value).filter((v) => raw.includes(v));
  return list.length ? list : null;
}

let venues: readonly ExchangeInfo[] = EXCHANGES;
let loaded = false;
let loading: Promise<readonly ExchangeInfo[]> | null = null;
const venueSubscribers = new Set<() => void>();

/** Venues users can pick right now: the server's list once loaded, the build's fallback before. */
export const getVenues = (): readonly ExchangeInfo[] => venues;

/** Subscribes to venue-list changes (for useSyncExternalStore); returns an unsubscribe. */
export function subscribeVenues(fn: () => void): () => void {
  venueSubscribers.add(fn);
  return () => venueSubscribers.delete(fn);
}

/** Replaces the venue list (the loader, and tests). An empty list keeps the fallback. */
export function setVenues(list: readonly ExchangeInfo[]) {
  venues = list.length ? list : EXCHANGES;
  for (const fn of venueSubscribers) fn();
}

/**
 * Loads the server's venue list once per page (GET /api/markets/exchanges). A failed load keeps the
 * fallback list and may be retried by the next caller.
 */
export function loadVenues(fetchImpl: typeof fetch = fetch): Promise<readonly ExchangeInfo[]> {
  if (loaded) return Promise.resolve(venues);
  loading ??= fetchImpl(`${API_URL}/api/markets/exchanges`, { credentials: "include" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((rows: unknown) => {
      const list = venuesFromRows(rows);
      loaded = list.length > 0;
      if (loaded) setVenues(list);
      return venues;
    })
    .catch(() => venues)
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Every venue the client can name: the server's list plus the built-ins (so old ids still parse). */
function knownVenues(): readonly ExchangeInfo[] {
  const builtIn = [...ALL_EXCHANGES, ...BROKER_VENUES];
  return venues === EXCHANGES ? builtIn : [...venues, ...builtIn.filter((b) => !venues.some((v) => v.id === b.id))];
}

/** The known venue a prefix ("BINANCE", "nse") names, by prefix or id. */
function venueByPrefix(prefix: string): ExchangeInfo | undefined {
  const up = prefix.toUpperCase();
  const lower = prefix.toLowerCase();
  return knownVenues().find((e) => e.short === up || e.id === lower);
}

/** Facts about a venue; a venue the client does not know gets a neutral placeholder named after its id. */
export function exchangeInfo(id: ExchangeId): ExchangeInfo {
  const known = knownVenues().find((e) => e.id === id);
  if (known) return known;
  return {
    id,
    label: id.toUpperCase(),
    short: id.toUpperCase(),
    commercialUse: false,
    attribution: { text: `${id.toUpperCase()} market data`, url: "" },
    assetClasses: [],
    markets: ["spot"],
    timezone: "UTC",
    calendarId: "24x7",
    defaultQuote: "",
    feed: "live",
    delaySec: 0,
    perUser: false,
    chartsOnly: false,
    intervals: null,
  };
}

// ---- Symbols ------------------------------------------------------------------------------

export interface MarketRef {
  exchange: ExchangeId;
  market: MarketType;
  /** Normalized symbol, e.g. BTCUSDT or M&M. */
  symbol: string;
}

/** Applied to the upper-cased id: optional prefix, the symbol (lazy, so ".P" stays a suffix), optional ".P". */
const QUALIFIED = /^(?:([A-Z][A-Z0-9_]{0,23}):)?([A-Z0-9][A-Z0-9._&-]{0,29}?)(\.P)?$/;

/**
 * Splits a market id into venue, market type and symbol. A prefix names its venue even when the
 * client does not know it ("NSE:RELIANCE" gives exchange "nse"): it is never mapped to Binance,
 * so an unknown market can only ever fail to load, not show another venue's data. Use
 * tryParseSymbol to refuse unknown venues.
 */
export function parseSymbol(id: string): MarketRef {
  const m = QUALIFIED.exec(id.trim().toUpperCase());
  if (!m) return { exchange: "binance", market: "spot", symbol: id };
  const ex = m[1] ? (venueByPrefix(m[1])?.id ?? m[1].toLowerCase()) : "binance";
  return { exchange: ex, market: m[3] ? "perp" : "spot", symbol: m[2] };
}

/** Like parseSymbol, but null for a malformed id or one whose prefix names no known venue. */
export function tryParseSymbol(id: string): MarketRef | null {
  const m = QUALIFIED.exec(id.trim().toUpperCase());
  if (!m) return null;
  if (m[1] && !venueByPrefix(m[1])) return null;
  return parseSymbol(id);
}

/**
 * True for a symbol we have no feed of our own for: an "EXCHANGE:" prefix that is not one of our
 * venues (e.g. "NSE:NIFTY", "NASDAQ:AAPL"; Indian markets are "DHAN:", US equities Binance's
 * "BINANCE:NVDAUSDT.P"). Paper trading, alerts and the AI analyst refuse such ids (data-lic-11).
 * Mirrors the backend's isUnservedSymbol (backend/src/exchanges/symbols.ts).
 */
export function isUnservedSymbol(id: string): boolean {
  const m = /^([A-Za-z][A-Za-z0-9_]*):/.exec(id.trim());
  return !!m && !venueByPrefix(m[1]);
}

/** Why an unserved symbol is refused. */
export const UNSERVED_NOTE = "This market has no data feed on this server, so paper trading and alerts are not available for it.";

/**
 * True for a market on a charts-only venue (a broker feed licensed to the account holder, e.g.
 * DHAN:NIFTY): it may be charted and watched, but paper trading, live trading, alerts, the AI
 * analyst, the screener, order flow, the trade tape and cross-venue aggregates refuse it.
 * Mirrors the backend's assertServerUsable (backend/src/exchanges/symbols.ts).
 */
export function isChartsOnly(id: string): boolean {
  if (!id || isUnservedSymbol(id)) return false;
  const m = /^([A-Za-z][A-Za-z0-9_]*):/.exec(id.trim());
  return !!m && venueByPrefix(m[1])?.chartsOnly === true;
}

/** Why a charts-only market is refused (tooltips, disabled buttons, refusals). */
export const CHARTS_ONLY_NOTE = "Not available for Indian market data";

/**
 * True for a plain Binance spot pair (BTCUSDT): the only ids live trading and server alerts accept.
 * Mirrors the backend's CRYPTO_PAIR_RE (backend/src/config.ts), which execution/routes.ts and
 * alerts/schema.ts use. Deliberately not built on tryParseSymbol, which also accepts ids the
 * backend rejects (M&M, BRK.B).
 */
export const isBinanceSpot = (id: string): boolean => /^[A-Z0-9]{2,20}$/.test(id);

/** Why server alerts and live trading refuse a symbol that is not a Binance spot pair (same text as the backend). */
export const SPOT_ONLY_NOTE = "Server alerts work on Binance spot pairs only";

/** The bar intervals a market's venue serves (every TIMEFRAMES value for most venues). */
export function intervalsFor(id: string): readonly Interval[] {
  const venue = knownVenues().find((e) => e.id === parseSymbol(id).exchange);
  return venue?.intervals ?? TIMEFRAMES.map((t) => t.value);
}

export const supportsInterval = (id: string, interval: Interval): boolean => intervalsFor(id).includes(interval);

/**
 * The interval to chart `id` at when its venue does not serve `interval`: the served one closest in
 * bar length (on a log scale, ties to the shorter), e.g. 4h becomes 1h on Dhan. Unchanged when served.
 */
export function fallbackInterval(id: string, interval: Interval): Interval {
  const list = intervalsFor(id);
  if (list.includes(interval) || list.length === 0) return interval;
  const want = Math.log(INTERVAL_SECONDS[interval]);
  let best = list[0];
  for (const iv of list) {
    const d = Math.abs(Math.log(INTERVAL_SECONDS[iv]) - want);
    const bestD = Math.abs(Math.log(INTERVAL_SECONDS[best]) - want);
    if (d < bestD - 1e-9 || (Math.abs(d - bestD) <= 1e-9 && INTERVAL_SECONDS[iv] < INTERVAL_SECONDS[best])) best = iv;
  }
  return best;
}

export function qualify(ref: MarketRef): string {
  if (ref.exchange === "binance" && ref.market === "spot") return ref.symbol;
  const prefix = knownVenues().find((e) => e.id === ref.exchange)?.short ?? ref.exchange.toUpperCase();
  return `${prefix}:${ref.symbol}${ref.market === "perp" ? ".P" : ""}`;
}

/** Quote assets, longest first so "FDUSD" wins over "USD". */
const QUOTES = ["FDUSD", "USDT", "USDC", "TUSD", "EUR", "TRY", "BRL", "USD", "BTC", "ETH", "BNB", "DAI"];

/** Base and quote of a market: from its instrument when loaded, else from known quote suffixes. */
export function splitPair(symbol: string): { base: string; quote: string } {
  const inst = instruments.get(symbol);
  if (inst) return { base: inst.baseAsset, quote: inst.quoteAsset };
  const ref = parseSymbol(symbol);
  const pair = ref.symbol;
  // Only crypto pairs end in a quote asset; a stock symbol is its own base.
  if (!exchangeInfo(ref.exchange).assetClasses.includes("crypto") && ref.exchange !== "binance") return { base: pair, quote: "" };
  const q = QUOTES.find((x) => pair.length > x.length && pair.endsWith(x));
  return q ? { base: pair.slice(0, -q.length), quote: q } : { base: pair, quote: "" };
}

export const baseOf = (id: string) => splitPair(id).base;

/** The currency a market is priced in: its instrument's, else its quote asset, else its venue's default quote. */
export function currencyOf(id: string): string {
  const inst = instruments.get(id);
  if (inst) return inst.currency;
  return splitPair(id).quote || exchangeInfo(parseSymbol(id).exchange).defaultQuote;
}

/** The quote shown after a base ("/USDT"); kept as the name components already use. */
export const quoteOf = currencyOf;

export const exchangeLabel = (id: ExchangeId) => exchangeInfo(id).label;

/** "Bybit Perp", "Binance Spot". */
export function venueLabel(id: string) {
  const r = parseSymbol(id);
  return `${exchangeLabel(r.exchange)} ${r.market === "perp" ? "Perp" : "Spot"}`;
}

/** The Binance USD-M perpetual that derivatives data for this market comes from. */
export const perpSymbolOf = (id: string) => parseSymbol(id).symbol;

/** The asset class of a market: its instrument's, else its venue's first. */
export function assetClassOf(id: string): AssetClass | null {
  const inst = instruments.get(id);
  if (inst) return inst.assetClass;
  return exchangeInfo(parseSymbol(id).exchange).assetClasses[0] ?? null;
}

/** The time zone a market's chart is shown in: its exchange's (UTC for crypto). */
export function timezoneOf(id: string): string {
  const inst = instruments.get(id);
  if (inst) return inst.timezone;
  const venue = knownVenues().find((e) => e.id === parseSymbol(id).exchange);
  return venue?.timezone ?? calendarFor(id).timezone;
}

/**
 * Distinct venues behind a set of market ids, in catalogue order (for the attribution footer).
 * Only venues this build offers count: a symbol saved before a venue was switched off gets no data,
 * so it is not credited.
 */
export function venuesOf(ids: Iterable<string>, offered: readonly ExchangeInfo[] = getVenues()): ExchangeInfo[] {
  const seen = new Set<ExchangeId>();
  for (const id of ids) if (id) seen.add(parseSymbol(id).exchange);
  return offered.filter((e) => seen.has(e.id));
}

/**
 * A saved market id moved onto a venue this build offers: a symbol on a switched-off crypto venue
 * (e.g. "BYBIT:BTCUSDT.P" from before the venue gate) becomes the Binance market of the same
 * pair and type. Ids on offered venues, ids on venues the client does not know, and unparseable
 * ones are returned unchanged.
 */
export function toOfferedVenue(id: string, offered: readonly ExchangeInfo[] = getVenues()): string {
  if (isUnservedSymbol(id)) return id;
  const ref = parseSymbol(id);
  if (offered.some((e) => e.id === ref.exchange) || !QUALIFIED.test(id.trim().toUpperCase())) return id;
  if (!ALL_EXCHANGES.some((e) => e.id === ref.exchange)) return id;
  return qualify({ ...ref, exchange: "binance" });
}

/**
 * The venues whose data is on screen: the visible chart cells, the focused chart and the
 * watchlist. Binance is always included, because the screener, derivatives panel and order flow
 * read Binance data whatever the charts show.
 */
export function sourcesOnScreen(
  screen: { charts?: readonly string[]; focused?: string; watchlist?: readonly string[] },
  offered: readonly ExchangeInfo[] = getVenues(),
): ExchangeInfo[] {
  return venuesOf(["BTCUSDT", ...(screen.charts ?? []), screen.focused ?? "", ...(screen.watchlist ?? [])], offered);
}

// ---- Instruments (GET /api/instrument) ---------------------------------------------------------

/** One instrument: what it is, what it is priced in, its price step and its clock. Mirrors the backend's Instrument. */
export interface Instrument {
  id: string;
  exchange: ExchangeId;
  market: MarketType;
  symbol: string;
  native: string;
  baseAsset: string;
  quoteAsset: string;
  currency: string;
  assetClass: AssetClass;
  /** Smallest price step the venue accepts; null when it publishes none. */
  tickSize: number | null;
  timezone: string;
  calendarId: CalendarId;
  feed: Feed;
  delaySec: number;
}

const instruments = new Map<string, Instrument>();
const instrumentLoads = new Map<string, Promise<Instrument | null>>();
const instrumentSubscribers = new Set<() => void>();

/** A loaded instrument, or null before loadInstrument() has answered. */
export const instrumentFor = (id: string): Instrument | null => instruments.get(id) ?? null;

/** Subscribes to newly loaded instruments; returns an unsubscribe. */
export function subscribeInstruments(fn: () => void): () => void {
  instrumentSubscribers.add(fn);
  return () => instrumentSubscribers.delete(fn);
}

/** Stores instruments (from /api/instrument, or the richer /api/symbols rows). */
export function rememberInstruments(list: readonly Partial<Instrument>[]) {
  let changed = false;
  for (const i of list) {
    if (typeof i.id !== "string" || typeof i.baseAsset !== "string" || typeof i.quoteAsset !== "string") continue;
    const ref = parseSymbol(i.id);
    instruments.set(i.id, {
      id: i.id,
      exchange: i.exchange ?? ref.exchange,
      market: i.market ?? ref.market,
      symbol: i.symbol ?? ref.symbol,
      native: i.native ?? ref.symbol,
      baseAsset: i.baseAsset,
      quoteAsset: i.quoteAsset,
      currency: i.currency ?? i.quoteAsset,
      assetClass: isAssetClass(i.assetClass) ? i.assetClass : "crypto",
      tickSize: typeof i.tickSize === "number" && i.tickSize > 0 ? i.tickSize : null,
      timezone: i.timezone ?? "UTC",
      calendarId: CALENDAR_IDS.includes(i.calendarId as CalendarId) ? (i.calendarId as CalendarId) : "24x7",
      feed: FEED_IDS.includes(i.feed as Feed) ? (i.feed as Feed) : "live",
      delaySec: typeof i.delaySec === "number" ? i.delaySec : 0,
    });
    changed = true;
  }
  if (changed) for (const fn of instrumentSubscribers) fn();
}

/** Loads (once per page) the instrument behind a market id; null when the server does not list it. */
export function loadInstrument(id: string, fetchImpl: typeof fetch = fetch): Promise<Instrument | null> {
  const have = instruments.get(id);
  if (have) return Promise.resolve(have);
  let p = instrumentLoads.get(id);
  if (!p) {
    p = fetchImpl(`${API_URL}/api/instrument?symbol=${encodeURIComponent(id)}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: Partial<Instrument> | null) => {
        if (!body) return null;
        rememberInstruments([{ ...body, id }]);
        return instruments.get(id) ?? null;
      })
      .catch(() => {
        instrumentLoads.delete(id); // a network failure may be retried later
        return null;
      });
    instrumentLoads.set(id, p);
  }
  return p;
}

// ---- Freshness ----------------------------------------------------------------------------

/** How fresh a number is; mirrors the backend's FeedStamp (backend/src/exchanges/types.ts). */
export type Feed = "live" | "delayed" | "eod" | "daily_ref" | "annual" | "closed";

export interface FeedMeta {
  feed: Feed;
  /** Seconds behind real time (0 when live). */
  delaySec: number;
  /** When the server produced the value (ms). */
  asOf: number;
}

const FEEDS: readonly Feed[] = ["live", "delayed", "eod", "daily_ref", "annual", "closed"];

/** The freshness fields of a WS message or REST payload, or null when it carries none. */
export function feedMetaOf(v: unknown): FeedMeta | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.feed !== "string" || !(FEEDS as readonly string[]).includes(o.feed) || typeof o.asOf !== "number") return null;
  return { feed: o.feed as Feed, delaySec: typeof o.delaySec === "number" ? o.delaySec : 0, asOf: o.asOf };
}

/** A live value with no update for this long is no longer shown as LIVE. */
export const LIVE_STALE_MS = 5 * 60_000;

export interface FeedBadge {
  /** Short badge text, e.g. "LIVE", "DELAYED 15M". */
  text: string;
  tone: "live" | "delayed" | "closed";
  /** Full sentence for the tooltip and screen readers. */
  title: string;
}

/** "14:05 UTC". */
export function utcClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

const agoText = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.round(ms / 60_000)}m`);

/**
 * The freshness badge for a value: LIVE, DELAYED (with its lag), EOD, DAILY REF, ANNUAL or CLOSED.
 * A live value that has not updated for LIVE_STALE_MS is shown as delayed, with its age.
 */
export function feedBadge(meta: FeedMeta, now: number): FeedBadge {
  const age = Math.max(0, now - meta.asOf);
  const at = utcClock(meta.asOf);
  switch (meta.feed) {
    case "live":
      return age > LIVE_STALE_MS
        ? { text: "DELAYED", tone: "delayed", title: `No update for ${agoText(age)} (last at ${at})` }
        : { text: "LIVE", tone: "live", title: `Streaming as it trades. Last update ${at}` };
    case "delayed": {
      const mins = Math.max(1, Math.round(meta.delaySec / 60));
      return { text: `DELAYED ${mins}M`, tone: "delayed", title: `Delayed ${mins} minutes. As of ${at}` };
    }
    case "eod":
      return { text: "EOD", tone: "delayed", title: `End-of-day value as of ${at}` };
    case "daily_ref":
      return { text: "DAILY REF", tone: "delayed", title: `Daily reference value as of ${at}` };
    case "annual":
      return { text: "ANNUAL", tone: "delayed", title: `Annual statistics; latest year ${new Date(meta.asOf).getUTCFullYear()}` };
    case "closed":
      return { text: "CLOSED", tone: "closed", title: `Market closed. Last value ${at}` };
  }
}

/**
 * The trading calendar of a market: its instrument's once loaded (GIFT NIFTY and MCX are 24x7, BSE
 * is XBOM), else its venue's (XNSE for Dhan), else what the id's prefix says (lib/calendar).
 */
export function calendarIdOf(id: string): CalendarId {
  const inst = instruments.get(id);
  if (inst) return inst.calendarId;
  const ref = parseSymbol(id);
  if (ref.exchange === "dhan") {
    // Before the instrument loads: GIFT NIFTY is 24x7; a future may be MCX (24x7) or NSE F&O, so it
    // gets 24x7 too (never a false CLOSED) until its instrument says.
    if (ref.symbol === "GIFTNIFTY" || /-FUT$/.test(ref.symbol)) return "24x7";
    if (ref.symbol.endsWith(".BSE")) return "XBOM";
  }
  const venue = knownVenues().find((e) => e.id === ref.exchange);
  return venue && venue.calendarId !== "24x7" ? venue.calendarId : calendarIdFor(id);
}

/**
 * The freshness badge for a value of `symbol`: feedBadge, except that a "live" feed on a market with
 * sessions (NSE, BSE...) reads CLOSED outside its session, since nothing trades then (indices keep
 * ticking after 15:30 IST). 24x7 markets (crypto, GIFT NIFTY, MCX) are unchanged.
 */
export function sessionFeedBadge(symbol: string, meta: FeedMeta, now: number): FeedBadge {
  if (meta.feed === "live") {
    const cal = calendarIdOf(symbol);
    if (cal !== "24x7" && !isOpen(getCalendar(cal), now)) {
      const b = feedBadge({ ...meta, feed: "closed" }, now);
      return { ...b, title: `Market closed (outside the ${cal} session). Last update ${utcClock(meta.asOf)}` };
    }
  }
  return feedBadge(meta, now);
}

/** "Snapshot 14:05 UTC": the label for a polled value that is not streaming. */
export const snapshotLabel = (asOf: number) => `Snapshot ${utcClock(asOf)}`;

// ---- Look-alike tickers ---------------------------------------------------------------------

/**
 * Index and fund names that crypto venues reuse for tokens. SPX on a crypto venue is a token, not
 * the S&P 500; SPYB, QQQB and XSPY are tokenised products, not the funds themselves.
 */
const INDEX_LIKE = new Set(["SPX", "SPX500", "NDX", "NAS100", "DJI", "DJIA", "US30", "RUT", "VIX", "SPY", "QQQ", "IWM", "NIFTY", "SENSEX"]);

/**
 * Listed stocks and ETFs that crypto venues wrap as tokenised or leveraged products (NVDAB, TSLAB,
 * TQQQB, SOXLB, MSTRB...): the largest US companies and funds, plus the leveraged ETFs and
 * crypto-linked stocks venues list.
 * Matched in wrapped form only: a bare name (DIA, COIN, META) can be a real, unrelated crypto token.
 */
const LISTED_EQUITY = new Set([
  // Large US companies and funds.
  "SPY", "QQQ", "DIA", "IWM", "NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "AMD", "PLTR",
  // Leveraged and inverse ETFs.
  "TQQQ", "SQQQ", "SOXL", "SOXS", "SPXL", "SPXS", "UPRO", "TSLL", "NVDL", "MSTU", "CONL",
  // Crypto-linked and other widely wrapped stocks.
  "MSTR", "COIN", "HOOD", "CRCL", "GOOG", "NFLX", "AVGO", "ORCL", "INTC", "BABA", "ARKK", "GME", "AMC",
]);

/**
 * Whether a pair's base asset shares its name with a stock index, fund or listed stock (so it
 * needs a token label).
 */
export function isIndexLikeTicker(id: string): boolean {
  // Only a crypto venue reuses index names for tokens; NSE:NIFTY on a stock venue is the index itself.
  if (assetClassOf(id) !== "crypto") return false;
  const base = baseOf(id).toUpperCase();

  if (INDEX_LIKE.has(base)) return true;
  // Tokenised wrappers: a leading X (XSPY), or a trailing B (SPYB, NVDAB) or X (TSLAX), around an
  // index, fund or stock name.
  const core = base.replace(/^X(?=[A-Z]{3})/, "").replace(/(?<=[A-Z]{3})[BX]$/, "");
  return core !== base && (INDEX_LIKE.has(core) || LISTED_EQUITY.has(core));
}

/** Tooltip for the token label on index-like tickers. */
export const INDEX_LIKE_NOTE = "Crypto token. Not the listed stock, index or fund with a similar name.";

// ---- Price step ----------------------------------------------------------------------

export { decimalsOf };

/**
 * Smallest price step for a market at `price` (data-step-6): the venue's own tick size once its
 * instrument is loaded (Binance PRICE_FILTER, Bybit priceFilter, OKX tickSz), so the chart's
 * `minMove`, alert levels and drawings snap to prices the venue can actually trade at. Before that,
 * or for a venue that publishes none, 10^-precision from lib/format.
 */
export function tickSizeFor(symbol: string, price: number): number {
  const tick = instruments.get(symbol)?.tickSize;
  return tick ?? 10 ** -precisionFor(price);
}

/** Decimal places prices of `symbol` are shown with: its tick size's, else what suits `price`. */
export function pricePrecisionFor(symbol: string, price: number): number {
  return precisionFor(price, displayTickOf(symbol));
}

/**
 * The tick size prices of `symbol` are shown with: its instrument's, else (Indian markets, whose
 * instrument may not be loaded yet) a rupee-and-paise 0.01, so NSE prices never flip between
 * 857.250 and 857.25.
 */
function displayTickOf(symbol: string): number | null {
  return instruments.get(symbol)?.tickSize ?? (parseSymbol(symbol).exchange === "dhan" ? 0.01 : null);
}

/** A price of `symbol` as text, with the decimals of its tick size (857.25 on NSE, 0.08123 for a small coin). */
export function formatPriceFor(symbol: string, price: number): string {
  return formatPrice(price, displayTickOf(symbol));
}

