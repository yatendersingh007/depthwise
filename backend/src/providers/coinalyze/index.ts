import { UpstreamError } from "../../exchanges/http.js";
import {
  assertAvailable,
  availability,
  budgetOf,
  envValue,
  fetchJson,
  num,
  SourceCache,
  type Cached,
  type DataSourceInfo,
  type ProviderDeps,
  type SnapshotSink,
} from "../data/source.js";

/**
 * Coinalyze (data-t0-derivs): open interest, funding and liquidations aggregated across the main
 * perpetual venues for one coin. Free key, 40 calls a minute, where every symbol in a request
 * counts as one call (up to 20 per request). One refresh reads three endpoints for at most
 * MAX_MARKETS markets, so it costs at most 3 × MAX_MARKETS calls; answers are cached 5 minutes.
 *
 * Every fresh aggregate is also stored in market_snapshots (kind "aggregate", key = coin), which
 * builds a history longer than Coinalyze's intraday retention and Binance's 30 days.
 *
 * Terms: free for public use when the data is cited with a link back to coinalyze.net.
 */
export const COINALYZE: DataSourceInfo = {
  id: "coinalyze",
  label: "Coinalyze",
  credit: { text: "Cross-venue derivatives data: Coinalyze", url: "https://coinalyze.net/" },
  feed: "delayed",
  delaySec: 60,
  ttlMs: 5 * 60_000,
  budget: { name: "Coinalyze", limits: { perMinute: 40 } },
  envKey: "COINALYZE_API_KEY",
  use: "Open interest, funding and liquidations summed across perpetual venues",
};

const BASE = "https://api.coinalyze.net/v1";
/** Perpetual markets per coin (one per venue). */
export const MAX_MARKETS = 6;
const CATALOG_TTL_MS = 24 * 3600_000;
/** Venues listed first when a coin trades on more than MAX_MARKETS of them (by open-interest share in 2026). */
const VENUE_ORDER = ["binance", "bybit", "okx", "bitget", "hyperliquid", "deribit", "gate", "bitmex", "kraken", "huobi", "htx", "kucoin", "bingx", "mexc"];
const QUOTE_ORDER = ["USDT", "USD", "USDC"];

export interface CoinalyzeMarket {
  symbol: string;
  exchange: string;
  symbol_on_exchange?: string;
  base_asset: string;
  quote_asset: string;
  is_perpetual: boolean;
}

export interface CoinalyzeExchange {
  name: string;
  code: string;
}

export interface VenueDerivs {
  /** Coinalyze market id, e.g. BTCUSDT_PERP.A. */
  symbol: string;
  venue: string;
  quote: string;
  openInterestUsd: number | null;
  /** Fraction, e.g. 0.0001 = 0.01% per funding period. */
  fundingRate: number | null;
  liquidatedLongsUsd: number | null;
  liquidatedShortsUsd: number | null;
}

export interface DerivAggregate {
  base: string;
  venues: VenueDerivs[];
  openInterestUsd: number | null;
  /** Average funding weighted by each venue's open interest (fraction). */
  fundingRateWeighted: number | null;
  /** Liquidations over the last 24 hours, USD. */
  liquidatedLongsUsd24h: number | null;
  liquidatedShortsUsd24h: number | null;
}

/** The perpetuals to aggregate for `base`: one per venue (USDT, then USD, then USDC), best-known venues first. */
export function pickMarkets(markets: readonly CoinalyzeMarket[], exchanges: readonly CoinalyzeExchange[], base: string, max = MAX_MARKETS): { market: CoinalyzeMarket; venue: string }[] {
  const names = new Map(exchanges.map((e) => [e.code, e.name]));
  const best = new Map<string, CoinalyzeMarket>();
  for (const m of markets) {
    if (!m.is_perpetual || m.base_asset?.toUpperCase() !== base) continue;
    const q = QUOTE_ORDER.indexOf(m.quote_asset?.toUpperCase());
    if (q < 0) continue;
    const prev = best.get(m.exchange);
    if (!prev || q < QUOTE_ORDER.indexOf(prev.quote_asset.toUpperCase())) best.set(m.exchange, m);
  }
  const rank = (venue: string) => {
    const i = VENUE_ORDER.findIndex((v) => venue.toLowerCase().includes(v));
    return i < 0 ? VENUE_ORDER.length : i;
  };
  return [...best.values()]
    .map((market) => ({ market, venue: names.get(market.exchange) ?? market.exchange }))
    .sort((a, b) => rank(a.venue) - rank(b.venue) || a.venue.localeCompare(b.venue))
    .slice(0, max);
}

interface ValueRow {
  symbol: string;
  value: number;
  update?: number;
}

interface LiqRow {
  symbol: string;
  history: { t: number; l: number; s: number }[];
}

/**
 * Sums the per-venue values. Coinalyze quotes funding in percent (0.01 = 0.01%), so it is divided
 * by 100 to match the fraction the rest of the app uses.
 */
export function aggregate(base: string, picked: { market: CoinalyzeMarket; venue: string }[], oi: ValueRow[], funding: ValueRow[], liqs: LiqRow[]): DerivAggregate {
  const bySymbol = <T extends { symbol: string }>(rows: T[]) => new Map(rows.map((r) => [r.symbol, r]));
  const oiMap = bySymbol(oi);
  const fMap = bySymbol(funding);
  const lMap = bySymbol(liqs);
  const venues: VenueDerivs[] = picked.map(({ market, venue }) => {
    const l = lMap.get(market.symbol);
    const sum = (k: "l" | "s") => (l ? l.history.reduce((a, h) => a + (num(h[k]) ?? 0), 0) : null);
    const f = num(fMap.get(market.symbol)?.value);
    return {
      symbol: market.symbol,
      venue,
      quote: market.quote_asset,
      openInterestUsd: num(oiMap.get(market.symbol)?.value),
      fundingRate: f == null ? null : f / 100,
      liquidatedLongsUsd: sum("l"),
      liquidatedShortsUsd: sum("s"),
    };
  });
  const total = (pick: (v: VenueDerivs) => number | null) => {
    const vals = venues.map(pick).filter((v): v is number => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  const weighted = venues.filter((v) => v.fundingRate != null && v.openInterestUsd != null && v.openInterestUsd > 0);
  const w = weighted.reduce((a, v) => a + v.openInterestUsd!, 0);
  return {
    base,
    venues,
    openInterestUsd: total((v) => v.openInterestUsd),
    fundingRateWeighted: w > 0 ? weighted.reduce((a, v) => a + v.fundingRate! * v.openInterestUsd!, 0) / w : null,
    liquidatedLongsUsd24h: total((v) => v.liquidatedLongsUsd),
    liquidatedShortsUsd24h: total((v) => v.liquidatedShortsUsd),
  };
}

/** A stored aggregate snapshot, for the history chart. */
export interface AggregatePoint {
  time: number;
  openInterestUsd: number | null;
  fundingRateWeighted: number | null;
  liquidatedLongsUsd24h: number | null;
  liquidatedShortsUsd24h: number | null;
}

export const BASE_RE = /^[A-Z0-9]{2,15}$/;

export class CoinalyzeProvider {
  readonly info = COINALYZE;
  private cache: SourceCache<DerivAggregate>;
  private catalog: SourceCache<{ markets: CoinalyzeMarket[]; exchanges: CoinalyzeExchange[] }>;
  private readonly now: () => number;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.now = deps.now ?? Date.now;
    const recorded = new Set(recordList());
    this.cache = new SourceCache({
      ttlMs: COINALYZE.ttlMs,
      now: deps.now,
      // The recorded coins stay cached however many other tickers are asked about.
      pin: (key) => recorded.has(key),
      snapshots: deps.snapshots ? { sink: deps.snapshots, source: COINALYZE.id, kind: "aggregate", minIntervalMs: 4 * 60_000 } : undefined,
    });
    this.catalog = new SourceCache({ ttlMs: CATALOG_TTL_MS, now: deps.now, retryMs: 5 * 60_000 });
  }

  private opts(weight: number, priority: "interactive" | "background") {
    return { fetch: this.deps.fetch, now: this.deps.now, budget: budgetOf(COINALYZE, this.deps), weight, priority, headers: { api_key: envValue("COINALYZE_API_KEY") ?? "" } };
  }

  private markets(priority: "interactive" | "background") {
    return this.catalog.get("catalog", async () => {
      const [markets, exchanges] = await Promise.all([
        fetchJson<CoinalyzeMarket[]>(COINALYZE.label, `${BASE}/future-markets`, this.opts(1, priority)),
        fetchJson<CoinalyzeExchange[]>(COINALYZE.label, `${BASE}/exchanges`, this.opts(1, priority)),
      ]);
      if (!Array.isArray(markets) || !Array.isArray(exchanges)) throw new UpstreamError(COINALYZE.label, 502, "Coinalyze returned an unexpected market list");
      return { data: { markets, exchanges } };
    });
  }

  /** Whether a fresh answer for the coin is cached, so asking again costs the shared budget nothing. */
  isCached(base: string): boolean {
    return this.cache.freshFor(base.toUpperCase()) > 0;
  }

  /** The cross-venue aggregate for a coin (e.g. "BTC"). */
  async aggregate(base: string, priority: "interactive" | "background" = "interactive"): Promise<Cached<DerivAggregate>> {
    assertAvailable(COINALYZE);
    const coin = base.toUpperCase();
    if (!this.isCached(coin)) {
      // Check the coin against the (24 h cached) market list first: a ticker with no perpetual is
      // answered empty without taking one of the cache's slots, so made-up tickers cannot push real entries out.
      const { data: catalog } = await this.markets(priority);
      if (!pickMarkets(catalog.markets, catalog.exchanges, coin).length) {
        const at = this.now();
        return { data: aggregate(coin, [], [], [], []), asOf: at, fetchedAt: at, stale: false };
      }
    }
    return this.cache.get(coin, async () => {
      const { data: catalog } = await this.markets(priority);
      const picked = pickMarkets(catalog.markets, catalog.exchanges, coin);
      // No perpetual for this coin: answer empty, but never store it (any 2-15 character base reaches
      // here, so storing would let anyone add rows to market_snapshots).
      if (!picked.length) return { data: aggregate(coin, [], [], [], []), persist: false };
      const symbols = picked.map((p) => p.market.symbol).join(",");
      const n = picked.length;
      const to = Math.floor(this.now() / 1000);
      const from = to - 24 * 3600;
      const q = encodeURIComponent(symbols);
      const [oi, funding, liqs] = await Promise.all([
        fetchJson<ValueRow[]>(COINALYZE.label, `${BASE}/open-interest?symbols=${q}&convert_to_usd=true`, this.opts(n, priority)),
        fetchJson<ValueRow[]>(COINALYZE.label, `${BASE}/funding-rate?symbols=${q}`, this.opts(n, priority)),
        fetchJson<LiqRow[]>(COINALYZE.label, `${BASE}/liquidation-history?symbols=${q}&interval=1hour&from=${from}&to=${to}&convert_to_usd=true`, this.opts(n, priority)),
      ]);
      const arr = <T>(v: T[]) => (Array.isArray(v) ? v : []);
      const updates = arr(oi).map((r) => num(r.update)).filter((v): v is number => v != null);
      return { data: aggregate(coin, picked, arr(oi), arr(funding), arr(liqs)), asOf: updates.length ? Math.max(...updates) : undefined };
    });
  }

  /** Stored aggregate snapshots for a coin, oldest first. */
  history(base: string, fromMs: number, limit = 2000): AggregatePoint[] {
    // Stored snapshots are still Coinalyze's data: the kill switch (and a missing key) turns them off too.
    assertAvailable(COINALYZE);
    const sink = this.deps.snapshots;
    if (!sink) return [];
    return sink
      .list<{ data: DerivAggregate }>(COINALYZE.id, "aggregate", base.toUpperCase(), { from: fromMs, limit })
      .map(({ time, payload }) => ({
        time,
        openInterestUsd: payload.data.openInterestUsd,
        fundingRateWeighted: payload.data.fundingRateWeighted,
        liquidatedLongsUsd24h: payload.data.liquidatedLongsUsd24h,
        liquidatedShortsUsd24h: payload.data.liquidatedShortsUsd24h,
      }))
      .reverse();
  }
}

/** Coins the recorder snapshots by default (COINALYZE_RECORD overrides; "off" disables). */
export const DEFAULT_RECORD = ["BTC", "ETH"];

export function recordList(raw = process.env.COINALYZE_RECORD): string[] {
  const v = raw?.trim();
  if (!v) return DEFAULT_RECORD;
  if (v.toLowerCase() === "off") return [];
  return v
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter((s) => BASE_RE.test(s))
    .slice(0, 10);
}

/**
 * Background recorder: refreshes each listed coin in turn so snapshots keep accumulating while
 * nobody has the panel open. One coin per tick (every 15 min / number of coins), at background
 * priority, so it never takes budget a user is waiting for. Idle while Coinalyze is off.
 */
export function startCoinalyzeRecorder(provider: CoinalyzeProvider, coins = recordList(), periodMs = 15 * 60_000): () => void {
  if (!coins.length) return () => {};
  let i = 0;
  const tick = () => {
    if (!availability(COINALYZE).enabled) return;
    const coin = coins[i++ % coins.length];
    provider.aggregate(coin, "background").catch(() => {});
  };
  const timer = setInterval(tick, Math.max(60_000, Math.floor(periodMs / coins.length)));
  timer.unref?.();
  return () => clearInterval(timer);
}

export type { SnapshotSink };
