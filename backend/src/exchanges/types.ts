import type { Interval } from "../config.js";
import type { Candle, Depth, Level, SymbolInfo, Ticker, Trade } from "../binance/rest.js";

export type { Candle, Depth, Level, SymbolInfo, Ticker, Trade };

export const EXCHANGES = ["binance", "bybit", "okx"] as const;
export type ExchangeId = (typeof EXCHANGES)[number];

export const MARKETS = ["spot", "perp"] as const;
/** "perp" = USDT/USDC-margined (linear) perpetual swaps. */
export type MarketType = (typeof MARKETS)[number];

export const isExchange = (v: unknown): v is ExchangeId => typeof v === "string" && (EXCHANGES as readonly string[]).includes(v);
export const isMarket = (v: unknown): v is MarketType => typeof v === "string" && (MARKETS as readonly string[]).includes(v);

/**
 * How fresh a number is. "live" streams as it happens; "delayed" lags by `delaySec`; "eod" is the
 * last session close; "daily_ref" is a once-a-day reference value; "closed" means the market is shut.
 */
export const FEEDS = ["live", "delayed", "eod", "daily_ref", "closed"] as const;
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

/** Licensing and freshness facts about one venue. */
export interface ProviderInfo {
  exchange: ExchangeId;
  label: string;
  attribution: Attribution;
  feed: Feed;
  delaySec: number;
  /**
   * False when the venue's terms allow personal or non-commercial use only. Such venues are
   * served only with ENABLE_NONCOMMERCIAL_VENUES set (see config.ts).
   */
  commercialUse: boolean;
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
}

/** REST + streams of one venue and market, all normalized to the shapes above. */
export interface ExchangeAdapter {
  exchange: ExchangeId;
  market: MarketType;
  /** e.g. "Bybit Perp". */
  label: string;
  intervals: readonly Interval[];
  klines(symbol: string, interval: Interval, q: KlineQuery): Promise<Candle[]>;
  symbols(): Promise<MarketSymbol[]>;
  tickers(symbols: string[]): Promise<Ticker[]>;
  /** Base-asset quantities, best price first. */
  depth(symbol: string, limit: number): Promise<Depth>;
  /** Oldest first. */
  trades(symbol: string, limit: number): Promise<Trade[]>;
  /** The upstream topic for a channel, or null when the venue has no such stream. */
  topic(channel: Channel, symbol: string, interval?: Interval): StreamTopic | null | Promise<StreamTopic | null>;
}
