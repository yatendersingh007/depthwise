/**
 * The deterministic market behind the fake Binance server.
 *
 * Every number is a pure function of (symbol, time): a smooth multi-period "price" per symbol, from
 * which candles, 24h tickers, order books, trades and the websocket frames are all derived. So the same
 * instant always yields the same data, REST history and the live stream agree with each other (the
 * forming candle in a kline response is the one the stream is updating), and nothing is random or
 * recorded. The static listings and the symbol universe live in fixtures/*.json (generate.ts).
 */
import fs from "node:fs";
import path from "node:path";

export interface UniverseEntry {
  base: string;
  quote: string;
  /** Anchor price the model oscillates around. */
  price: number;
  /** 24h traded value in the quote asset. */
  volumeUsd: number;
  tick: number;
  /** Volatility factor (1 = typical). */
  vol: number;
}

const FIXTURES = path.join(__dirname, "fixtures");
const readFixture = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8")) as T;

export const universe: Record<string, UniverseEntry> = readFixture("universe.json");
export const spotExchangeInfo: { symbols: { symbol: string }[] } = readFixture("spot-exchangeInfo.json");
export const futuresExchangeInfo: { symbols: { symbol: string }[] } = readFixture("futures-exchangeInfo.json");

// ---- Hashing -------------------------------------------------------------------------------------

/** A stable 32-bit hash of a string (FNV-1a). */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A stable number in [0, 1) for a key. */
export const unit = (key: string): number => hash32(key) / 4294967296;

// ---- Price model ---------------------------------------------------------------------------------

/** [period in seconds, amplitude as a fraction of price] for the sinusoids summed into the log price. */
const WAVES: readonly (readonly [number, number])[] = [
  [6 * 86_400, 0.03],
  [86_400, 0.015],
  [3 * 3_600, 0.006],
  [2_400, 0.0025],
  [420, 0.001],
  [90, 0.0004],
  [17, 0.00015],
];

const phases = new Map<string, number[]>();
function phasesOf(symbol: string): number[] {
  let p = phases.get(symbol);
  if (!p) {
    p = WAVES.map((_, k) => unit(`${symbol}#${k}`) * 2 * Math.PI);
    phases.set(symbol, p);
  }
  return p;
}

export function entryOf(symbol: string): UniverseEntry | undefined {
  return universe[symbol];
}

/** Decimals of a tick size (0.01 -> 2). */
const decimalsOf = (tick: number) => Math.max(0, Math.round(-Math.log10(tick)));

/** Rounds a price to the symbol's tick. */
export function roundPrice(symbol: string, p: number): number {
  const e = universe[symbol];
  const tick = e?.tick ?? 0.01;
  return Number((Math.round(p / tick) * tick).toFixed(decimalsOf(tick)));
}

/** The model price of a symbol at a time (ms). Not rounded to the tick. */
export function priceAt(symbol: string, tMs: number): number {
  const e = universe[symbol];
  if (!e) return NaN;
  const ph = phasesOf(symbol);
  const t = tMs / 1000;
  let x = 0;
  for (let k = 0; k < WAVES.length; k++) x += WAVES[k][1] * e.vol * Math.sin((2 * Math.PI * t) / WAVES[k][0] + ph[k]);
  return e.price * Math.exp(x);
}

const fmt = (symbol: string, p: number): string => {
  const e = universe[symbol];
  return roundPrice(symbol, p).toFixed(decimalsOf(e?.tick ?? 0.01));
};
export const fmtPrice = fmt;

/** Quantity text with 8 decimals, like Binance. */
export const fmtQty = (q: number): string => q.toFixed(8);

// ---- Intervals -----------------------------------------------------------------------------------

export const INTERVAL_MS: Record<string, number> = {
  "1s": 1_000,
  "1m": 60_000,
  "3m": 180_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "6h": 21_600_000,
  "8h": 28_800_000,
  "12h": 43_200_000,
  "1d": 86_400_000,
  "3d": 259_200_000,
  "1w": 604_800_000,
  "1M": 30 * 86_400_000,
};

/** Monday 00:00 UTC is how Binance aligns weekly candles (the epoch itself was a Thursday). */
const WEEK_OFFSET = 4 * 86_400_000;

/** The open time of the candle containing t. */
export function alignOpen(interval: string, tMs: number): number {
  if (interval === "1M") {
    const d = new Date(tMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }
  const ms = INTERVAL_MS[interval];
  if (interval === "1w") return Math.floor((tMs - WEEK_OFFSET) / ms) * ms + WEEK_OFFSET;
  return Math.floor(tMs / ms) * ms;
}

export function nextOpen(interval: string, open: number): number {
  if (interval === "1M") {
    const d = new Date(open);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  return open + INTERVAL_MS[interval];
}

export function prevOpen(interval: string, open: number): number {
  if (interval === "1M") {
    const d = new Date(open);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1);
  }
  return open - INTERVAL_MS[interval];
}

export const isInterval = (v: string): boolean => v in INTERVAL_MS;

/** Every symbol's history starts here (candles before it do not exist). */
export const HISTORY_START = Date.UTC(2020, 0, 1);

// ---- Candles -------------------------------------------------------------------------------------

export interface Candle {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Base asset volume. */
  volume: number;
  quoteVolume: number;
  trades: number;
  /** True once the candle's interval is over. */
  closed: boolean;
}

/** The candle that opens at `open`, as it looks at time `now` (a forming candle has a partial range). */
export function candleAt(symbol: string, interval: string, open: number, now: number): Candle | null {
  if (!universe[symbol] || open > now) return null;
  const full = nextOpen(interval, open);
  const end = Math.min(full, now);
  const span = end - open;
  const n = Math.max(2, Math.min(48, Math.ceil(span / 15_000)));
  let hi = -Infinity;
  let lo = Infinity;
  let sum = 0;
  for (let i = 0; i <= n; i++) {
    const p = priceAt(symbol, open + (span * i) / n);
    if (p > hi) hi = p;
    if (p < lo) lo = p;
    sum += p;
  }
  const o = priceAt(symbol, open);
  const c = priceAt(symbol, end);
  const progress = span / (full - open);
  const wickUp = unit(`${symbol}|${interval}|${open}|u`) * 0.0006 * progress;
  const wickDown = unit(`${symbol}|${interval}|${open}|d`) * 0.0006 * progress;
  const high = Math.max(hi, o, c) * (1 + wickUp);
  const low = Math.min(lo, o, c) * (1 - wickDown);
  const e = universe[symbol];
  const avg = sum / (n + 1);
  // Traded value per ms from the 24h volume, jittered per candle so volume bars differ.
  const jitter = 0.6 + 0.8 * unit(`${symbol}|${interval}|${open}|v`);
  const quoteVolume = (e.volumeUsd / 86_400_000) * span * jitter;
  const volume = quoteVolume / avg;
  return {
    openTime: open,
    closeTime: full - 1,
    open: Number(fmt(symbol, o)),
    high: Number(fmt(symbol, high)),
    low: Number(fmt(symbol, low)),
    close: Number(fmt(symbol, c)),
    volume,
    quoteVolume,
    trades: Math.max(1, Math.round(span / 700)),
    closed: now >= full,
  };
}

export type RawKline = [number, string, string, string, string, string, number, string, number, string, string, string];

export function toRawKline(symbol: string, c: Candle): RawKline {
  const f = (v: number) => fmt(symbol, v);
  return [
    c.openTime,
    f(c.open),
    f(c.high),
    f(c.low),
    f(c.close),
    fmtQty(c.volume),
    c.closeTime,
    c.quoteVolume.toFixed(8),
    c.trades,
    fmtQty(c.volume * 0.5),
    (c.quoteVolume * 0.5).toFixed(8),
    "0",
  ];
}

export interface KlineParams {
  interval: string;
  limit: number;
  startTime?: number;
  endTime?: number;
}

/** Binance's kline selection rules: latest `limit` up to endTime, or `limit` from startTime. */
export function klines(symbol: string, q: KlineParams, now: number): RawKline[] {
  const out: RawKline[] = [];
  const last = Math.min(q.endTime ?? now, now);
  if (q.startTime != null) {
    let open = alignOpen(q.interval, Math.max(q.startTime, HISTORY_START));
    if (open < q.startTime) open = nextOpen(q.interval, open);
    while (out.length < q.limit && open <= last) {
      const c = candleAt(symbol, q.interval, open, now);
      if (!c) break;
      out.push(toRawKline(symbol, c));
      open = nextOpen(q.interval, open);
    }
    return out;
  }
  let open = alignOpen(q.interval, last);
  while (out.length < q.limit && open >= HISTORY_START) {
    const c = candleAt(symbol, q.interval, open, now);
    if (c) out.unshift(toRawKline(symbol, c));
    open = prevOpen(q.interval, open);
  }
  return out;
}

// ---- 24h ticker ----------------------------------------------------------------------------------

export interface Ticker24h {
  symbol: string;
  last: number;
  open: number;
  high: number;
  low: number;
  changePct: number;
  volume: number;
  quoteVolume: number;
}

const DAY = 86_400_000;

export function ticker24h(symbol: string, now: number): Ticker24h | null {
  const e = universe[symbol];
  if (!e) return null;
  const last = Number(fmt(symbol, priceAt(symbol, now)));
  const open = Number(fmt(symbol, priceAt(symbol, now - DAY)));
  let hi = Math.max(last, open);
  let lo = Math.min(last, open);
  for (let i = 1; i < 48; i++) {
    const p = priceAt(symbol, now - DAY + (DAY * i) / 48);
    if (p > hi) hi = p;
    if (p < lo) lo = p;
  }
  const quoteVolume = e.volumeUsd * (0.92 + 0.16 * Math.sin(now / 3_600_000 + hash32(symbol)));
  return {
    symbol,
    last,
    open,
    high: Number(fmt(symbol, hi)),
    low: Number(fmt(symbol, lo)),
    changePct: open ? Number((((last - open) / open) * 100).toFixed(3)) : 0,
    volume: quoteVolume / last,
    quoteVolume,
  };
}

/** The /ticker/24hr row, as Binance spells it. */
export function raw24h(symbol: string, now: number) {
  const t = ticker24h(symbol, now);
  if (!t) return null;
  const f = (v: number) => fmt(symbol, v);
  return {
    symbol,
    priceChange: f(t.last - t.open),
    priceChangePercent: t.changePct.toFixed(3),
    weightedAvgPrice: f((t.last + t.open) / 2),
    prevClosePrice: f(t.open),
    lastPrice: f(t.last),
    lastQty: "0.01000000",
    bidPrice: f(t.last),
    askPrice: f(t.last),
    openPrice: f(t.open),
    highPrice: f(t.high),
    lowPrice: f(t.low),
    volume: fmtQty(t.volume),
    quoteVolume: t.quoteVolume.toFixed(8),
    openTime: now - DAY,
    closeTime: now,
    firstId: 1,
    lastId: 2,
    count: 100_000,
  };
}

// ---- Order book ----------------------------------------------------------------------------------

/** Order book levels around the model price at time `now`, deterministic for a given second. */
export function depthAt(symbol: string, limit: number, now: number): { bids: [string, string][]; asks: [string, string][] } {
  const e = universe[symbol];
  const bids: [string, string][] = [];
  const asks: [string, string][] = [];
  if (!e) return { bids, asks };
  const mid = priceAt(symbol, now);
  // One tick of spread, then levels a few ticks apart (wider for expensive symbols).
  const gap = Math.max(e.tick, Math.round((mid * 0.00004) / e.tick) * e.tick);
  const best = Math.floor(mid / e.tick) * e.tick;
  const second = Math.floor(now / 1000);
  // Typical resting size in base units: about 25k of quote per level.
  const size = 25_000 / mid;
  for (let i = 0; i < limit; i++) {
    const bidP = best - i * gap;
    const askP = best + e.tick + i * gap;
    if (bidP > 0) bids.push([fmt(symbol, bidP), fmtQty(size * (0.2 + 1.6 * unit(`${symbol}|b${i}|${second}`)))]);
    asks.push([fmt(symbol, askP), fmtQty(size * (0.2 + 1.6 * unit(`${symbol}|a${i}|${second}`)))]);
  }
  return { bids, asks };
}

// ---- Trades --------------------------------------------------------------------------------------

/** One aggregate trade per 250 ms slot; the trade id is the slot number, so ids are stable. */
export const TRADE_SLOT_MS = 250;

export interface AggTrade {
  a: number;
  p: string;
  q: string;
  f: number;
  l: number;
  T: number;
  m: boolean;
}

export function tradeAt(symbol: string, id: number): AggTrade {
  const T = id * TRADE_SLOT_MS;
  const price = priceAt(symbol, T);
  const notional = 300 + 14_000 * unit(`${symbol}|tq|${id}`) ** 3;
  return {
    a: id,
    p: fmt(symbol, price),
    q: fmtQty(notional / price),
    f: id,
    l: id,
    T,
    m: unit(`${symbol}|ts|${id}`) < 0.5,
  };
}

export const slotOf = (now: number) => Math.floor(now / TRADE_SLOT_MS);

/** The last `limit` trades up to now, or `limit` from `fromId` upwards (oldest first). */
export function aggTrades(symbol: string, limit: number, now: number, fromId?: number): AggTrade[] {
  const latest = slotOf(now);
  const start = fromId != null ? fromId : latest - limit + 1;
  const out: AggTrade[] = [];
  for (let id = Math.max(0, start); id <= latest && out.length < limit; id++) out.push(tradeAt(symbol, id));
  return out;
}

// ---- Futures extras ------------------------------------------------------------------------------

export function premiumIndex(symbol: string, now: number) {
  const mark = priceAt(symbol, now);
  const index = mark * (1 - 0.0002 * Math.sin(now / 900_000));
  const nextFunding = Math.ceil(now / (8 * 3_600_000)) * 8 * 3_600_000;
  return {
    symbol,
    markPrice: fmt(symbol, mark),
    indexPrice: fmt(symbol, index),
    estimatedSettlePrice: fmt(symbol, index),
    lastFundingRate: (0.0001 + 0.00005 * Math.sin(hash32(symbol))).toFixed(8),
    interestRate: "0.00010000",
    nextFundingTime: nextFunding,
    time: now,
  };
}

/** Settled funding points, oldest first, 8 h apart ending at the last settlement. */
export function fundingRates(symbol: string, limit: number, now: number) {
  const last = Math.floor(now / (8 * 3_600_000)) * 8 * 3_600_000;
  const out = [];
  for (let i = limit - 1; i >= 0; i--) {
    const t = last - i * 8 * 3_600_000;
    out.push({
      symbol,
      fundingTime: t,
      fundingRate: (0.0001 + 0.00008 * Math.sin(t / 3_600_000 / 5 + hash32(symbol))).toFixed(8),
      markPrice: fmt(symbol, priceAt(symbol, t)),
    });
  }
  return out;
}

const PERIOD_MS: Record<string, number> = {
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "6h": 21_600_000,
  "12h": 43_200_000,
  "1d": 86_400_000,
};

/** Futures statistics series (open interest, long/short ratios, taker volume), oldest first. */
export function statSeries(kind: "oi" | "ratio" | "taker", symbol: string, period: string, limit: number, now: number) {
  const ms = PERIOD_MS[period] ?? 3_600_000;
  const last = Math.floor(now / ms) * ms;
  const rows = [];
  for (let i = Math.min(limit, 500) - 1; i >= 0; i--) {
    const t = last - i * ms;
    const wave = Math.sin(t / 6 / 3_600_000 + hash32(symbol));
    const price = priceAt(symbol, t);
    if (kind === "oi") {
      const contracts = (universe[symbol]?.volumeUsd ?? 1e7) / price / 4;
      rows.push({ symbol, sumOpenInterest: (contracts * (1 + 0.05 * wave)).toFixed(3), sumOpenInterestValue: (contracts * price * (1 + 0.05 * wave)).toFixed(2), timestamp: t });
    } else if (kind === "ratio") {
      const long = 0.5 + 0.06 * wave;
      rows.push({ symbol, longShortRatio: (long / (1 - long)).toFixed(4), longAccount: long.toFixed(4), shortAccount: (1 - long).toFixed(4), timestamp: t });
    } else {
      const buy = 1000 * (1 + 0.2 * wave);
      const sell = 1000 * (1 - 0.2 * wave);
      rows.push({ buySellRatio: (buy / sell).toFixed(4), buyVol: buy.toFixed(3), sellVol: sell.toFixed(3), timestamp: t });
    }
  }
  return rows;
}
