import { bollinger, ema, macd, rsi, sma, type Series } from "./indicators";
import type { Candle } from "./types";

export type StrategyKey = "maCross" | "rsiReversion" | "macdCross" | "bbReversion";

export const STRATEGIES: { value: StrategyKey; label: string; description: string }[] = [
  {
    value: "maCross",
    label: "MA crossover",
    description: "Buys when the fast moving average crosses above the slow one; sells (or goes short) when it crosses below.",
  },
  {
    value: "rsiReversion",
    label: "RSI reversal",
    description: "Buys when RSI climbs back above the oversold level; sells (or goes short) when it drops back below overbought.",
  },
  {
    value: "macdCross",
    label: "MACD signal cross",
    description: "Buys when the MACD line crosses above its signal line; sells (or goes short) when it crosses below.",
  },
  {
    value: "bbReversion",
    label: "Bollinger reversal",
    description: "Buys when price closes back above the lower band; sells (or goes short) when it closes back below the upper band.",
  },
];

export interface BacktestSettings {
  strategy: StrategyKey;
  maCross: { type: "sma" | "ema"; fast: number; slow: number };
  rsiReversion: { period: number; oversold: number; overbought: number };
  macdCross: { fast: number; slow: number; signal: number };
  bbReversion: { period: number; mult: number };
  direction: "long" | "both";
  capital: number;
  /** Share of equity committed per trade, in percent. */
  sizePct: number;
  /** Commission per side, in percent of the traded value. */
  feePct: number;
  /** 0 disables the stop-loss / take-profit. */
  stopPct: number;
  takePct: number;
  /** Candles of history to test on; 0 = all available history (up to MAX_HISTORY_BARS). */
  bars: number;
}

export const DEFAULT_BACKTEST: BacktestSettings = {
  strategy: "maCross",
  maCross: { type: "ema", fast: 9, slow: 21 },
  rsiReversion: { period: 14, oversold: 30, overbought: 70 },
  macdCross: { fast: 12, slow: 26, signal: 9 },
  bbReversion: { period: 20, mult: 2 },
  direction: "long",
  capital: 10_000,
  sizePct: 100,
  feePct: 0.1,
  stopPct: 0,
  takePct: 0,
  bars: 1000,
};

/** Ceiling for "All history": 200k bars is the full history of most pairs at 30m and above. */
export const MAX_HISTORY_BARS = 200_000;

/** History lengths offered in the tester; 0 = all available history. */
export const HISTORY_OPTIONS = [1000, 5000, 20_000, 50_000, 100_000, 0];

export interface Trade {
  side: "long" | "short";
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  exitReason: "signal" | "stop" | "take" | "end";
  qty: number;
  pnl: number;
  pnlPct: number;
}

export interface EquityPoint {
  time: number;
  value: number;
}

export interface BacktestStats {
  netProfit: number;
  netProfitPct: number;
  trades: number;
  winRate: number;
  profitFactor: number;
  maxDrawdown: number;
  maxDrawdownPct: number;
  buyHoldPct: number;
  avgTradePct: number;
  fees: number;
}

export interface BacktestResult {
  trades: Trade[];
  equity: EquityPoint[];
  /** Buy-and-hold of the same capital, for comparison. */
  benchmark: EquityPoint[];
  stats: BacktestStats;
}

type Signal = "long" | "short" | null;

const at = (s: Series | number, i: number) => (typeof s === "number" ? s : s[i]);

/** `a` crossed `b` between bar i-1 and bar i (dir 1 = upwards, -1 = downwards). */
function crossed(a: Series, b: Series | number, i: number, dir: 1 | -1) {
  if (i < 1) return false;
  const a0 = a[i - 1];
  const a1 = a[i];
  const b0 = at(b, i - 1);
  const b1 = at(b, i);
  if (a0 == null || a1 == null || b0 == null || b1 == null) return false;
  return dir > 0 ? a0 <= b0 && a1 > b1 : a0 >= b0 && a1 < b1;
}

function signals(candles: Candle[], s: BacktestSettings): Signal[] {
  const closes = candles.map((c) => c.close);
  let up: (i: number) => boolean;
  let down: (i: number) => boolean;
  switch (s.strategy) {
    case "maCross": {
      const ma = s.maCross.type === "ema" ? ema : sma;
      const fast = ma(closes, s.maCross.fast);
      const slow = ma(closes, s.maCross.slow);
      up = (i) => crossed(fast, slow, i, 1);
      down = (i) => crossed(fast, slow, i, -1);
      break;
    }
    case "rsiReversion": {
      const r = rsi(closes, s.rsiReversion.period);
      up = (i) => crossed(r, s.rsiReversion.oversold, i, 1);
      down = (i) => crossed(r, s.rsiReversion.overbought, i, -1);
      break;
    }
    case "macdCross": {
      const m = macd(closes, s.macdCross.fast, s.macdCross.slow, s.macdCross.signal);
      up = (i) => crossed(m.macd, m.signal, i, 1);
      down = (i) => crossed(m.macd, m.signal, i, -1);
      break;
    }
    case "bbReversion": {
      const b = bollinger(closes, s.bbReversion.period, s.bbReversion.mult);
      up = (i) => crossed(closes, b.lower, i, 1);
      down = (i) => crossed(closes, b.upper, i, -1);
      break;
    }
  }
  return candles.map((_, i) => (up(i) ? "long" : down(i) ? "short" : null));
}

interface Position {
  side: "long" | "short";
  qty: number;
  entryPrice: number;
  entryTime: number;
  entryFee: number;
  notional: number;
}

/**
 * Bar-by-bar simulation. Signals are read at a bar's close and filled at the
 * next bar's open, so a trade never uses prices it couldn't have seen.
 * Stop-loss / take-profit are checked against each bar's high/low; if both
 * fall inside one bar the stop is assumed to fill first (the cautious case).
 * A position still open at the end is closed at the last close.
 */
export function runBacktest(candles: Candle[], s: BacktestSettings): BacktestResult {
  const sig = signals(candles, s);
  const fee = s.feePct / 100;
  const trades: Trade[] = [];
  const equity: EquityPoint[] = [];
  let cash = s.capital;
  let pos: Position | null = null;
  let pending: "long" | "short" | "exit" | null = null;
  let fees = 0;

  const open = (side: Position["side"], price: number, time: number): Position => {
    const notional = (cash * s.sizePct) / 100;
    const f = notional * fee;
    cash += side === "long" ? -(notional + f) : notional - f;
    fees += f;
    return { side, qty: notional / price, entryPrice: price, entryTime: time, entryFee: f, notional };
  };

  const close = (p: Position, price: number, time: number, reason: Trade["exitReason"]) => {
    const value = p.qty * price;
    const f = value * fee;
    cash += p.side === "long" ? value - f : -(value + f);
    fees += f;
    const gross = (p.side === "long" ? price - p.entryPrice : p.entryPrice - price) * p.qty;
    const pnl = gross - p.entryFee - f;
    trades.push({
      side: p.side,
      entryTime: p.entryTime,
      entryPrice: p.entryPrice,
      exitTime: time,
      exitPrice: price,
      exitReason: reason,
      qty: p.qty,
      pnl,
      pnlPct: (pnl / p.notional) * 100,
    });
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];

    if (pending) {
      if (pos && (pending === "exit" || pending !== pos.side)) {
        close(pos, c.open, c.time, "signal");
        pos = null;
      }
      if (pending !== "exit" && !pos) pos = open(pending, c.open, c.time);
      pending = null;
    }

    if (pos) {
      const long = pos.side === "long";
      const stop = s.stopPct > 0 ? pos.entryPrice * (1 + ((long ? -1 : 1) * s.stopPct) / 100) : null;
      const take = s.takePct > 0 ? pos.entryPrice * (1 + ((long ? 1 : -1) * s.takePct) / 100) : null;
      let exit: [number, Trade["exitReason"]] | null = null;
      if (stop != null && (long ? c.low <= stop : c.high >= stop)) {
        exit = [long ? Math.min(c.open, stop) : Math.max(c.open, stop), "stop"];
      } else if (take != null && (long ? c.high >= take : c.low <= take)) {
        exit = [long ? Math.max(c.open, take) : Math.min(c.open, take), "take"];
      }
      if (exit) {
        close(pos, exit[0], c.time, exit[1]);
        pos = null;
      }
    }

    if (sig[i] === "long" && pos?.side !== "long") pending = "long";
    else if (sig[i] === "short") {
      if (s.direction === "both" && pos?.side !== "short") pending = "short";
      else if (s.direction === "long" && pos?.side === "long") pending = "exit";
    }

    const value = pos == null ? cash : pos.side === "long" ? cash + pos.qty * c.close : cash - pos.qty * c.close;
    equity.push({ time: c.time, value });
  }

  const last = candles[candles.length - 1];
  if (pos && last) {
    close(pos, last.close, last.time, "end");
    equity[equity.length - 1].value = cash;
  }

  const first = candles[0];
  const benchmark = first ? candles.map((c) => ({ time: c.time, value: (s.capital * c.close) / first.close })) : [];

  return { trades, equity, benchmark, stats: stats(trades, equity, s.capital, fees, candles) };
}

function stats(trades: Trade[], equity: EquityPoint[], capital: number, fees: number, candles: Candle[]): BacktestStats {
  const final = equity.length ? equity[equity.length - 1].value : capital;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  for (const t of trades) {
    if (t.pnl > 0) {
      grossProfit += t.pnl;
      wins++;
    } else grossLoss -= t.pnl;
  }

  let peak = capital;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  for (const { value } of equity) {
    peak = Math.max(peak, value);
    if (peak - value > maxDrawdown) {
      maxDrawdown = peak - value;
      maxDrawdownPct = ((peak - value) / peak) * 100;
    }
  }

  const first = candles[0];
  const last = candles[candles.length - 1];
  return {
    netProfit: final - capital,
    netProfitPct: ((final - capital) / capital) * 100,
    trades: trades.length,
    winRate: trades.length ? (wins / trades.length) * 100 : 0,
    profitFactor: grossLoss === 0 ? (grossProfit > 0 ? Infinity : 0) : grossProfit / grossLoss,
    maxDrawdown,
    maxDrawdownPct,
    buyHoldPct: first && last ? (last.close / first.close - 1) * 100 : 0,
    avgTradePct: trades.length ? trades.reduce((sum, t) => sum + t.pnlPct, 0) / trades.length : 0,
    fees,
  };
}

/**
 * Thins a long series to about `max` points for display, keeping each
 * bucket's lowest and highest value (so drawdowns and peaks survive) and the
 * final point.
 */
export function downsample(points: EquityPoint[], max: number): EquityPoint[] {
  if (points.length <= max) return points;
  const size = Math.ceil(points.length / (max / 2));
  const out: EquityPoint[] = [];
  for (let i = 0; i < points.length; i += size) {
    let lo = points[i];
    let hi = points[i];
    for (let j = i + 1; j < Math.min(i + size, points.length); j++) {
      if (points[j].value < lo.value) lo = points[j];
      if (points[j].value > hi.value) hi = points[j];
    }
    if (lo === hi) out.push(lo);
    else if (lo.time < hi.time) out.push(lo, hi);
    else out.push(hi, lo);
  }
  const last = points[points.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

/**
 * The value of a time series at `time`: its last point at or before it (null before the first point or
 * for an empty series). The equity hover reads the full-resolution series with this, since the drawn
 * lines are downsampled to different timestamps and a crosshair often has no drawn point to read.
 */
export function valueAtOrBefore(points: readonly EquityPoint[], time: number): number | null {
  let lo = 0;
  let hi = points.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].time <= time) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found < 0 ? null : points[found].value;
}
