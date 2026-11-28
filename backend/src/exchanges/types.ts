import type { Interval } from "../config.js";
import type { Candle, Depth, Level, SymbolInfo, Ticker, Trade } from "../binance/rest.js";
import type { CalendarId } from "../calendar/calendar.js";
import type { Capability } from "../plans.js";
import type { BudgetLimits } from "../providers/budget.js";

export type { Candle, Depth, Level, SymbolInfo, Ticker, Trade };

/** The crypto venues built into this server; other providers register at runtime (exchanges/registry.ts). */
export const BUILTIN_EXCHANGES = ["binance", "bybit", "okx"] as const;
/** A provider id from the registry (lower case, e.g. "binance"). Open, so a new vendor needs no change here. */
export type ExchangeId = string;

/** What kind of thing an instrument is; drives symbol-search tabs, calendars and which features apply. */
export const ASSET_CLASSES = ["crypto", "stock", "etf", "index", "fx", "commodity", "rates"] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];
export const isAssetClass = (v: unknown): v is AssetClass => typeof v === "string" && (ASSET_CLASSES as readonly string[]).includes(v);

export const MARKETS = ["spot", "perp"] as const;
/** "perp" = USDT/USDC-margined (linear) perpetual swaps. */
export type MarketType = (typeof MARKETS)[number];

export const isMarket = (v: unknown): v is MarketType => typeof v === "string" && (MARKETS as readonly string[]).includes(v);

/**
 * How fresh a number is. "live" streams as it happens; "delayed" lags by `delaySec`; "eod" is the
 * last session close; "daily_ref" is a once-a-day reference value; "annual" is a yearly statistic (macro
 * indicators); "closed" means the market is shut.
 */
export const FEEDS = ["live", "delayed", "eod", "daily_ref", "annual", "closed"] as const;
export type Feed = (typeof FEEDS)[number];

/** Freshness stamp carried by every market-data message and REST payload. */
export interface FeedStamp {
  /** The venue the data came from. */
  source: ExchangeId;
  feed: Feed;
  /** How far behind real time the data is, in seconds (0 when live). */
  delaySec: number;
  /** When the server produced or relayed it (ms). */
  asOf: number;
}

/** The credit line a venue requires next to its data. */
export interface Attribution {
  text: string;
  url: string;
}

/** Licensing, freshness and market facts about one data provider (a venue or a vendor). */
export interface ProviderInfo {
  exchange: ExchangeId;
  label: string;
  /** What clients type before the colon in a qualified symbol ("BINANCE" in BINANCE:BTCUSDT.P). */
  prefix: string;
  attribution: Attribution;
  feed: Feed;
  delaySec: number;
  /**
   * False when the venue's terms allow personal or non-commercial use only. Such venues are
   * served only with ENABLE_NONCOMMERCIAL_VENUES set (see config.ts).
   */
  commercialUse: boolean;
  /** Asset classes it lists; the first is the default for its instruments. */
  assetClasses: readonly AssetClass[];
  /** Kinds of data it can serve at all (plans narrow this per user, plans.ts). */
  capabilities: readonly Capability[];
  /** Exchange time zone (IANA) its bars and sessions are shown in. */
  timezone: string;
  /** Trading calendar of its instruments (calendar/calendar.ts). */
  calendarId: CalendarId;
  /** Quote asset or currency searches open on (e.g. "USDT", "INR"). */
  defaultQuote: string;
  /** Env var (e.g. "ACME_API_KEY") that must be set before the provider is served. */
  requiresEnv?: string;
  /** Rate-limit budget every caller of this provider spends from (providers/budget.ts). */
  budget?: BudgetLimits;
  /** Valid native symbols after upper-casing; default CRYPTO_SYMBOL_RE (registry.ts). */
  symbolPattern?: RegExp;
  /**
   * The feed is personal to the signed-in user (e.g. their own broker login) and must never be
   * relayed to anyone else: hub keys for it carry the user id (ws/hub.ts).
   */
  perUser?: boolean;
  /**
   * Its data may be shown only on the requester's own charts, watchlists and order book (a broker
   * feed licensed to one account holder). Paper trading, server alerts, the screener, the AI analyst
   * and cross-venue aggregates refuse its symbols (exchanges/symbols.ts assertServerUsable).
   */
  chartsOnly?: boolean;
}

/**
 * One instrument as clients render it: what it is, what it is priced in, its price step and the
 * clock it trades on. `id` is the qualified id used everywhere else (BTCUSDT, OKX:ETHUSDT.P).
 */
export interface Instrument {
  id: string;
  exchange: ExchangeId;
  market: MarketType;
  symbol: string;
  native: string;
  baseAsset: string;
  quoteAsset: string;
  /** Currency prices and P&L are in (the quote asset for crypto pairs). */
  currency: string;
  assetClass: AssetClass;
  /** Smallest price increment the venue accepts; null when the venue does not publish one. */
  tickSize: number | null;
  timezone: string;
  calendarId: CalendarId;
  feed: Feed;
  delaySec: number;
}

/** One tradable instrument on one venue. `symbol` is normalized (BTCUSDT) whatever the venue calls it. */
export interface MarketRef {
  exchange: ExchangeId;
  market: MarketType;
  symbol: string;
}

/** A symbol as listed by /api/symbols. `symbol` is the qualified id clients use everywhere else. */
export interface MarketSymbol extends SymbolInfo {
  exchange: ExchangeId;
  market: MarketType;
  /** The venue's own instrument id (e.g. BTC-USDT-SWAP). */
  native: string;
  /** Price step from the venue's listing (Binance PRICE_FILTER, Bybit priceFilter, OKX tickSz). */
  tickSize?: number;
  /** Overrides of the provider defaults for this one instrument. */
  assetClass?: AssetClass;
  currency?: string;
  timezone?: string;
  calendarId?: CalendarId;
  /** Human name for search ("Reliance Industries", "Nifty 50"), when the venue gives one. */
  name?: string;
  /** The exchange it is listed on, for venues that route several (Dhan: NSE, BSE, MCX). */
  listing?: string;
  /** "future" for a dated futures contract; absent for spot instruments and perpetuals. */
  contract?: "future";
  /** Futures only: expiry date, "YYYY-MM-DD". */
  expiry?: string;
}

export interface KlineQuery {
  limit: number;
  /** Open time in ms; with it, candles are read forwards from here. */
  startTime?: number;
  /** Open time in ms; nothing after it is returned. */
  endTime?: number;
}

/** Mark price and funding of a perpetual. */
export interface MarkInfo {
  markPrice: number;
  indexPrice: number;
  /** Current (predicted) funding rate as a fraction, e.g. 0.0001 = 0.01%. */
  fundingRate: number;
  /** ms */
  nextFundingTime: number;
  /** ms */
  time: number;
}

/** A forced liquidation. `side` is the position that was liquidated. */
export interface Liquidation {
  symbol: string;
  side: "long" | "short";
  price: number;
  qty: number;
  /** price × qty in the quote asset. */
  notional: number;
  /** ms */
  time: number;
}

/**
 * A normalized upstream stream event. `stream` is the upstream topic it came from; the hub
 * strips it and rewrites `symbol` to the id the browser subscribed with.
 */
export type StreamMessage =
  | { type: "kline"; stream: string; symbol: string; interval: string; candle: Candle; closed: boolean }
  | { type: "ticker"; stream: string; ticker: Ticker }
  | { type: "depth"; stream: string; symbol: string; bids: Level[]; asks: Level[] }
  | { type: "trades"; stream: string; symbol: string; trades: Trade[] }
  | { type: "mark"; stream: string; symbol: string; mark: MarkInfo }
  | { type: "liquidations"; stream: string; symbol: string; liquidations: Liquidation[] };

export type Channel = "kline" | "ticker" | "depth" | "trades" | "mark" | "liquidations";

/** The upstream connection a topic lives on (see exchanges/upstream.ts). */
export interface TopicSource {
  subscribe(topic: string): void;
  unsubscribe(topic: string): void;
  on(event: "message", fn: (msg: StreamMessage) => void): unknown;
  on(event: "status", fn: (status: UpstreamStatus) => void): unknown;
  readonly name: string;
  readonly status: UpstreamStatus;
  /** Distinct topics browsers may hold open on this source at once (the venue's per-connection limit, with headroom). */
  readonly maxTopics?: number;
}

export type UpstreamStatus = { ok: true } | { ok: false; error: string; blocked: boolean };

export interface StreamTopic {
  source: TopicSource;
  topic: string;
  /**
   * The stream belongs to one user (a broker feed opened with their own token): the hub keys it by
   * user id and never shares it with another socket (data-arch-8).
   */
  perUser?: boolean;
}

/** Who is asking for a stream; per-user providers need `userId` to open the right upstream. */
export interface TopicContext {
  userId?: string;
}

/**
 * Who is asking for REST data. Per-user providers (ProviderInfo.perUser) read `userId` to use that
 * user's own login; every other adapter ignores it.
 */
export type MarketContext = TopicContext;

/** REST + streams of one venue and market, all normalized to the shapes above. */
export interface ExchangeAdapter {
  exchange: ExchangeId;
  market: MarketType;
  /** e.g. "Bybit Perp". */
  label: string;
  intervals: readonly Interval[];
  klines(symbol: string, interval: Interval, q: KlineQuery, ctx?: MarketContext): Promise<Candle[]>;
  /** The venue's listing. Reference data only (no prices), the same for every caller. */
  symbols(ctx?: MarketContext): Promise<MarketSymbol[]>;
  tickers(symbols: string[], ctx?: MarketContext): Promise<Ticker[]>;
  /**
   * Prices for a whole listing at once (thousands of symbols), for lists that sort by change: from
   * the venue's shared quote cache and what is already known of previous closes, never one call per
   * symbol. `pending` counts rows whose change is still being read (they come back with
   * `changePending`). Only venues with big listings and previous closes to read (Dhan) offer it.
   */
  snapshot?(symbols: string[], ctx?: MarketContext): Promise<{ tickers: Ticker[]; pending: number }>;
  /** Base-asset quantities, best price first. */
  depth(symbol: string, limit: number, ctx?: MarketContext): Promise<Depth>;
  /** Oldest first. */
  trades(symbol: string, limit: number, ctx?: MarketContext): Promise<Trade[]>;
  /**
   * False for intervals whose bars must not go through the shared SQLite candle cache (e.g. months
   * that open at local midnight, which the cache's UTC month arithmetic would close too early).
   */
  cacheable?(interval: Interval): boolean;
  /**
   * The upstream topic for a channel, or null when the venue has no such stream. Per-user providers
   * read `ctx.userId` and return a topic on that user's own upstream, marked `perUser`.
   */
  topic(channel: Channel, symbol: string, interval?: Interval, ctx?: TopicContext): StreamTopic | null | Promise<StreamTopic | null>;
}
