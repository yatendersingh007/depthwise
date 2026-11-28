import { toCandle, toTicker, type Candle, type Raw24h, type RawKline, type SymbolInfo } from "../binance/rest.js";
import type { WeightBudget } from "./budget.js";
import {
  buildRow,
  CORE_TIMEFRAMES,
  EXTRA_TIMEFRAMES,
  mergeCandles,
  TF_SEC,
  type CandlesByTf,
  type DerivativesInfo,
  type ExtraTimeframe,
  type ScreenerRow,
  type TickerSnap,
  type Timeframe,
} from "./rows.js";
import { UpstreamError, type FetchJson } from "./upstream.js";

export type { Timeframe } from "./rows.js";
const TIMEFRAMES: readonly Timeframe[] = [...CORE_TIMEFRAMES, ...EXTRA_TIMEFRAMES];
/** Order in which missing candles are loaded: the always-on timeframes first. */
const TF_RANK: Record<Timeframe, number> = { "1h": 0, "4h": 1, "15m": 2, "1d": 3 };
/**
 * The most traded pairs (the rows a client sees first, the table sorts by volume) get every served
 * timeframe before the rest of the universe gets any, so their 4h columns and sparklines fill in
 * seconds instead of waiting for a full 1h pass over the whole market.
 */
export const FIRST_SCREEN_SYMBOLS = 80;

/**
 * Sort key for a candle series that has no data yet; the lowest key is loaded first. Tier 0 (the
 * first screen) beats tier 1 (everything else); inside a tier the timeframe rank decides, then the
 * traded volume.
 */
export function missingKlineKey(tier: 0 | 1, tfRank: number, quoteVolume: number): number {
  return (tier * 4 + tfRank) * 1e18 - quoteVolume;
}
const TF_MS = (tf: Timeframe) => TF_SEC[tf] * 1000;
/**
 * A timeframe's cache is refreshed at least this often, and whenever a new bar opens. Values use
 * the live price as the forming bar, so a mid-bar refresh only matters for volume; 15m therefore
 * refreshes once per bar and 1d every two hours.
 */
const REFRESH_MS: Record<Timeframe, number> = { "15m": 15 * 60_000, "1h": 10 * 60_000, "4h": 30 * 60_000, "1d": 2 * 3600_000 };

/** Bars kept per symbol and timeframe: enough to settle EMA(50) and Wilder RSI(14). */
const KLINE_KEEP = 150;
// Binance request weights.
const KLINE_WEIGHT = 2;
const TICKER_ALL_WEIGHT = 80;
const EXCHANGE_INFO_WEIGHT = 20;

const TICK_MS = 250;
const TICKER_MS = 30_000;
const UNIVERSE_MS = 3600_000;
const RETRY_MS = 60_000;
const TICKER_RETRY_MS = 15_000;
/** With no requests for this long the refresher stops; the next request restarts it. */
const IDLE_MS = 10 * 60_000;
const MAX_INFLIGHT = 8;

/** Quote currency of the screened pairs, and bases that are pegged (nothing to screen). */
const QUOTE = "USDT";
const PEGGED = new Set(["USDC", "FDUSD", "TUSD", "USDP", "DAI", "BUSD", "EUR", "AEUR", "EURI", "USD1", "USDE", "RLUSD", "BFUSD", "XUSD"]);

interface KlineSlot {
  candles: Candle[];
  fetchedAt: number;
  retryAt: number;
}

export interface ScreenerSnapshot {
  /** When any screened value last changed (ms), null before the first data. */
  updatedAt: number | null;
  /** When prices (24h tickers) were last refreshed (ms). */
  tickersAt: number | null;
  /** Symbols with candles per timeframe; ready15m / ready1d only while those timeframes are served. */
  coverage: { symbols: number; ready1h: number; ready4h: number; ready15m?: number; ready1d?: number };
  /** Background budget, so clients can explain slow warm-up. */
  budget: { perMinute: number; used: number; pausedUntil: number | null };
  /** Last upstream problem, cleared by the next success. */
  error: string | null;
  rows: ScreenerRow[];
}

export interface ScreenerServiceOptions {
  fetchJson: FetchJson;
  budget: WeightBudget;
  loadSymbols: () => Promise<SymbolInfo[]>;
  now?: () => number;
}

/**
 * Background refresher for the screener. Prices come from one all-symbols 24h ticker call; candles
 * are cached per symbol and timeframe and refreshed incrementally (a few bars at a time) under a
 * request-weight budget, most liquid and most stale first, so a full pass is spread out over
 * minutes instead of bursting. Requests are served from the cached snapshot.
 */
export class ScreenerService {
  private readonly fetchJson: FetchJson;
  private readonly budget: WeightBudget;
  private readonly loadSymbols: () => Promise<SymbolInfo[]>;
  private readonly now: () => number;

  /** symbol → base asset */
  private universe = new Map<string, string>();
  private universeAt = 0;
  private universeRetryAt = 0;
  private tickers = new Map<string, TickerSnap>();
  private tickersAt = 0;
  private tickersRetryAt = 0;
  private klines: Record<Timeframe, Map<string, KlineSlot>> = { "15m": new Map(), "1h": new Map(), "4h": new Map(), "1d": new Map() };
  /** Extra timeframes being served, and until when (a client asking again extends it). */
  private extras = new Map<ExtraTimeframe, number>();
  private derivatives = new Map<string, DerivativesInfo>();
  private inflight = new Set<string>();
  private busy = { universe: false, tickers: false };
  private lastError: string | null = null;
  private version = 0;
  private updatedAt = 0;
  private cache: { version: number; snapshot: ScreenerSnapshot; body: string } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTouch = 0;
  private readyWaiters = new Set<() => void>();

  constructor(o: ScreenerServiceOptions) {
    this.fetchJson = o.fetchJson;
    this.budget = o.budget;
    this.loadSymbols = o.loadSymbols;
    this.now = o.now ?? Date.now;
  }

  /** Marks client interest; starts the refresher if it is not running. */
  touch() {
    this.lastTouch = this.now();
    if (!this.timer) {
      this.timer = setInterval(() => this.tick(), TICK_MS);
      this.timer.unref?.();
      this.tick();
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get hasPrices() {
    return this.tickers.size > 0;
  }

  /** Resolves once prices are loaded, or after `timeoutMs`. */
  whenReady(timeoutMs: number): Promise<void> {
    if (this.hasPrices) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.readyWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.readyWaiters.add(done);
    });
  }

  /**
   * A client uses these optional timeframes (15m / 1d RSI or trend): load and serve them for the
   * next IDLE_MS. Unknown names are ignored. Returns the extras now served.
   */
  want(timeframes: Iterable<string>): ExtraTimeframe[] {
    const until = this.now() + IDLE_MS;
    for (const tf of timeframes) {
      if (!(EXTRA_TIMEFRAMES as readonly string[]).includes(tf)) continue;
      const extra = tf as ExtraTimeframe;
      // A newly served timeframe changes the row shape (and coverage), so the snapshot is rebuilt.
      if (!this.extras.has(extra)) this.version++;
      this.extras.set(extra, until);
    }
    return this.activeExtras();
  }

  /** The optional timeframes currently served, in a fixed order. */
  activeExtras(): ExtraTimeframe[] {
    return EXTRA_TIMEFRAMES.filter((tf) => this.extras.has(tf));
  }

  private isActive(tf: Timeframe) {
    return (CORE_TIMEFRAMES as readonly Timeframe[]).includes(tf) || this.extras.has(tf as ExtraTimeframe);
  }

  /** Stops serving extra timeframes nobody asked for in IDLE_MS, and frees their candles. */
  private expireExtras(now: number) {
    for (const [tf, until] of this.extras) {
      if (now < until) continue;
      this.extras.delete(tf);
      this.klines[tf].clear();
      this.version++;
    }
  }

  /** Derivatives data (funding, open interest) by symbol, pushed by a derivatives module. */
  setDerivatives(data: ReadonlyMap<string, DerivativesInfo>) {
    this.derivatives = new Map(data);
    this.changed();
  }

  /** The current result set and its JSON, rebuilt only when data changed. */
  snapshot(): { snapshot: ScreenerSnapshot; body: string; etag: string } {
    if (!this.cache || this.cache.version !== this.version) {
      const now = this.now();
      const extras = this.activeExtras();
      const served: readonly Timeframe[] = [...CORE_TIMEFRAMES, ...extras];
      const rows: ScreenerRow[] = [];
      for (const [symbol, t] of this.tickers) {
        const base = this.universe.get(symbol);
        if (base === undefined) continue;
        const candles: CandlesByTf = {};
        for (const tf of served) candles[tf] = this.klines[tf].get(symbol)?.candles;
        rows.push(buildRow(t, base, candles, now, this.derivatives.get(symbol), extras));
      }
      rows.sort((a, b) => b.quoteVolume - a.quoteVolume);
      const ready = (tf: Timeframe) => [...this.klines[tf].values()].filter((s) => s.candles.length > 0).length;
      const coverage: ScreenerSnapshot["coverage"] = { symbols: this.universe.size, ready1h: ready("1h"), ready4h: ready("4h") };
      if (extras.includes("15m")) coverage.ready15m = ready("15m");
      if (extras.includes("1d")) coverage.ready1d = ready("1d");
      const snapshot: ScreenerSnapshot = {
        updatedAt: this.updatedAt || null,
        tickersAt: this.tickersAt || null,
        coverage,
        budget: { perMinute: this.budget.perMinute, used: this.budget.used(), pausedUntil: this.budget.pausedUntil || null },
        error: this.lastError,
        rows,
      };
      this.cache = { version: this.version, snapshot, body: JSON.stringify(snapshot) };
    }
    return { ...this.cache, etag: `W/"screener-${this.cache.version}"` };
  }

  /** One scheduler step; exposed for tests. */
  tick() {
    const now = this.now();
    if (now - this.lastTouch > IDLE_MS) return this.stop();
    this.expireExtras(now);
    if (!this.busy.universe && now >= Math.max(this.universeAt + UNIVERSE_MS, this.universeRetryAt)) {
      if (this.budget.tryTake(EXCHANGE_INFO_WEIGHT)) void this.refreshUniverse();
    }
    if (this.universe.size === 0) return;
    if (!this.busy.tickers && now >= Math.max(this.tickersAt + TICKER_MS, this.tickersRetryAt)) {
      if (this.budget.tryTake(TICKER_ALL_WEIGHT)) void this.refreshTickers();
    }
    // Klines are ordered by traded volume, so they wait for the first prices.
    if (this.tickers.size === 0) return;
    this.pumpKlines(now);
  }

  /** Starts kline requests up to MAX_INFLIGHT while the budget allows. */
  private pumpKlines(now: number) {
    while (this.inflight.size < MAX_INFLIGHT) {
      const task = this.nextKlineTask(now);
      if (!task || !this.budget.tryTake(KLINE_WEIGHT)) break;
      void this.refreshKlines(task.symbol, task.tf);
    }
  }

  private changed() {
    this.version++;
    this.updatedAt = this.now();
  }

  private fail(err: unknown) {
    this.lastError = err instanceof Error ? err.message : String(err);
    this.version++;
  }

  private async refreshUniverse() {
    this.busy.universe = true;
    try {
      const symbols = await this.loadSymbols();
      const next = new Map(symbols.filter((s) => s.quoteAsset === QUOTE && !PEGGED.has(s.baseAsset)).map((s) => [s.symbol, s.baseAsset]));
      if (next.size === 0) throw new Error("No tradable USDT pairs returned");
      this.universe = next;
      this.universeAt = this.now();
      for (const tf of TIMEFRAMES) for (const sym of this.klines[tf].keys()) if (!next.has(sym)) this.klines[tf].delete(sym);
      for (const sym of this.tickers.keys()) if (!next.has(sym)) this.tickers.delete(sym);
      this.changed();
    } catch (err) {
      this.universeRetryAt = this.now() + RETRY_MS;
      this.fail(err);
    } finally {
      this.busy.universe = false;
    }
  }

  private async refreshTickers() {
    this.busy.tickers = true;
    try {
      const raw = await this.fetchJson<Raw24h[]>("/api/v3/ticker/24hr");
      const next = new Map<string, TickerSnap>();
      for (const r of raw) {
        if (!this.universe.has(r.symbol)) continue;
        const t = toTicker(r);
        if (t.price > 0) next.set(t.symbol, t);
      }
      this.tickers = next;
      this.tickersAt = this.now();
      this.lastError = null;
      this.changed();
      for (const resolve of [...this.readyWaiters]) resolve();
    } catch (err) {
      this.tickersRetryAt = this.now() + TICKER_RETRY_MS;
      this.fail(err);
    } finally {
      this.busy.tickers = false;
    }
  }

  private isDue(slot: KlineSlot | undefined, tf: Timeframe, now: number) {
    if (!slot) return true;
    if (now < slot.retryAt) return false;
    if (slot.candles.length === 0) return true;
    const period = TF_MS(tf);
    return now - slot.fetchedAt >= REFRESH_MS[tf] || Math.floor(now / period) > Math.floor(slot.fetchedAt / period);
  }

  /** The traded volume of the FIRST_SCREEN_SYMBOLS-th pair: pairs at or above it are the first screen. */
  private firstScreenVolume(): number {
    const volumes = [...this.tickers.values()].map((t) => t.quoteVolume).sort((a, b) => b - a);
    return volumes[Math.min(FIRST_SCREEN_SYMBOLS, volumes.length) - 1] ?? 0;
  }

  /** Missing data first (first screen, then the rest; 1h, 4h, then the extras; most traded first), then the stalest cache. */
  private nextKlineTask(now: number): { symbol: string; tf: Timeframe } | null {
    let best: { symbol: string; tf: Timeframe; missing: boolean; key: number } | null = null;
    const served = TIMEFRAMES.filter((tf) => this.isActive(tf));
    const firstScreenVolume = this.firstScreenVolume();
    for (const symbol of this.universe.keys()) {
      for (const tf of served) {
        if (this.inflight.has(`${tf}:${symbol}`)) continue;
        const slot = this.klines[tf].get(symbol);
        if (!this.isDue(slot, tf, now)) continue;
        const missing = !slot?.candles.length;
        // Lower key wins: missing → by timeframe rank, then by -volume; stale → by last fetch time.
        const volume = this.tickers.get(symbol)?.quoteVolume ?? 0;
        const key = missing ? missingKlineKey(volume >= firstScreenVolume ? 0 : 1, TF_RANK[tf], volume) : (slot?.fetchedAt ?? 0);
        if (!best || (missing && !best.missing) || (missing === best.missing && key < best.key)) best = { symbol, tf, missing, key };
      }
    }
    return best;
  }

  private async refreshKlines(symbol: string, tf: Timeframe) {
    const id = `${tf}:${symbol}`;
    this.inflight.add(id);
    const map = this.klines[tf];
    const cached = map.get(symbol)?.candles ?? [];
    const last = cached.at(-1);
    const now = this.now();
    // The cached last bar (to finalize it) plus every bar opened since.
    const barsSince = last ? Math.floor((now - last.time * 1000) / TF_MS(tf)) + 1 : KLINE_KEEP;
    const limit = Math.min(KLINE_KEEP, Math.max(2, barsSince));
    try {
      const raw = await this.fetchJson<RawKline[]>(`/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`);
      // The timeframe stopped being served while this was in flight: drop the result.
      if (!this.isActive(tf)) return;
      const fresh = raw.map(toCandle);
      // A gap wider than one request means the cache is too old to extend.
      const candles = barsSince > KLINE_KEEP ? fresh : mergeCandles(cached, fresh, KLINE_KEEP);
      map.set(symbol, { candles, fetchedAt: this.now(), retryAt: 0 });
      this.changed();
    } catch (err) {
      if (!this.isActive(tf)) return;
      // 400 = symbol gone or invalid: wait for the next universe refresh instead of retrying.
      const wait = err instanceof UpstreamError && err.status === 400 ? UNIVERSE_MS : RETRY_MS;
      map.set(symbol, { candles: cached, fetchedAt: map.get(symbol)?.fetchedAt ?? 0, retryAt: this.now() + wait });
      if (!(err instanceof UpstreamError && err.status === 400)) this.fail(err);
    } finally {
      this.inflight.delete(id);
      // Refill the slot now instead of waiting for the next tick (up to TICK_MS of idle per request).
      if (this.timer) this.pumpKlines(this.now());
    }
  }
}
