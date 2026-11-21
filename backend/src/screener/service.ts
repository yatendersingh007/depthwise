import { toCandle, toTicker, type Candle, type Raw24h, type RawKline, type SymbolInfo } from "../binance/rest.js";
import type { WeightBudget } from "./budget.js";
import { buildRow, mergeCandles, type DerivativesInfo, type ScreenerRow, type TickerSnap } from "./rows.js";
import { UpstreamError, type FetchJson } from "./upstream.js";

export type Timeframe = "1h" | "4h";
const TIMEFRAMES: readonly Timeframe[] = ["1h", "4h"];
const TF_MS: Record<Timeframe, number> = { "1h": 3600_000, "4h": 4 * 3600_000 };
/** A timeframe's cache is refreshed at least this often, and whenever a new bar opens. */
const REFRESH_MS: Record<Timeframe, number> = { "1h": 10 * 60_000, "4h": 30 * 60_000 };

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
const MAX_INFLIGHT = 4;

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
  coverage: { symbols: number; ready1h: number; ready4h: number };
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
  private klines: Record<Timeframe, Map<string, KlineSlot>> = { "1h": new Map(), "4h": new Map() };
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

  /** Derivatives data (funding, open interest) by symbol, pushed by a derivatives module. */
  setDerivatives(data: ReadonlyMap<string, DerivativesInfo>) {
    this.derivatives = new Map(data);
    this.changed();
  }

  /** The current result set and its JSON, rebuilt only when data changed. */
  snapshot(): { snapshot: ScreenerSnapshot; body: string; etag: string } {
    if (!this.cache || this.cache.version !== this.version) {
      const now = this.now();
      const rows: ScreenerRow[] = [];
      for (const [symbol, t] of this.tickers) {
        const base = this.universe.get(symbol);
        if (base === undefined) continue;
        rows.push(buildRow(t, base, this.klines["1h"].get(symbol)?.candles, this.klines["4h"].get(symbol)?.candles, now, this.derivatives.get(symbol)));
      }
      rows.sort((a, b) => b.quoteVolume - a.quoteVolume);
      const ready = (tf: Timeframe) => [...this.klines[tf].values()].filter((s) => s.candles.length > 0).length;
      const snapshot: ScreenerSnapshot = {
        updatedAt: this.updatedAt || null,
        tickersAt: this.tickersAt || null,
        coverage: { symbols: this.universe.size, ready1h: ready("1h"), ready4h: ready("4h") },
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
    if (!this.busy.universe && now >= Math.max(this.universeAt + UNIVERSE_MS, this.universeRetryAt)) {
      if (this.budget.tryTake(EXCHANGE_INFO_WEIGHT)) void this.refreshUniverse();
    }
    if (this.universe.size === 0) return;
    if (!this.busy.tickers && now >= Math.max(this.tickersAt + TICKER_MS, this.tickersRetryAt)) {
      if (this.budget.tryTake(TICKER_ALL_WEIGHT)) void this.refreshTickers();
    }
    // Klines are ordered by traded volume, so they wait for the first prices.
    if (this.tickers.size === 0) return;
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
    const period = TF_MS[tf];
    return now - slot.fetchedAt >= REFRESH_MS[tf] || Math.floor(now / period) > Math.floor(slot.fetchedAt / period);
  }

  /** Missing data first (1h before 4h, most traded first), then the stalest cache. */
  private nextKlineTask(now: number): { symbol: string; tf: Timeframe } | null {
    let best: { symbol: string; tf: Timeframe; missing: boolean; key: number } | null = null;
    for (const symbol of this.universe.keys()) {
      for (const tf of TIMEFRAMES) {
        if (this.inflight.has(`${tf}:${symbol}`)) continue;
        const slot = this.klines[tf].get(symbol);
        if (!this.isDue(slot, tf, now)) continue;
        const missing = !slot?.candles.length;
        // Lower key wins: missing → 1h first, then by -volume; stale → by last fetch time.
        const key = missing ? (tf === "1h" ? 0 : 1e18) - (this.tickers.get(symbol)?.quoteVolume ?? 0) : (slot?.fetchedAt ?? 0);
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
    const barsSince = last ? Math.floor((now - last.time * 1000) / TF_MS[tf]) + 1 : KLINE_KEEP;
    const limit = Math.min(KLINE_KEEP, Math.max(2, barsSince));
    try {
      const raw = await this.fetchJson<RawKline[]>(`/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=${limit}`);
      const fresh = raw.map(toCandle);
      // A gap wider than one request means the cache is too old to extend.
      const candles = barsSince > KLINE_KEEP ? fresh : mergeCandles(cached, fresh, KLINE_KEEP);
      map.set(symbol, { candles, fetchedAt: this.now(), retryAt: 0 });
      this.changed();
    } catch (err) {
      // 400 = symbol gone or invalid: wait for the next universe refresh instead of retrying.
      const wait = err instanceof UpstreamError && err.status === 400 ? UNIVERSE_MS : RETRY_MS;
      map.set(symbol, { candles: cached, fetchedAt: map.get(symbol)?.fetchedAt ?? 0, retryAt: this.now() + wait });
      if (!(err instanceof UpstreamError && err.status === 400)) this.fail(err);
    } finally {
      this.inflight.delete(id);
    }
  }
}
