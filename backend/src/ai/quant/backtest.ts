import type { Candle } from "../../binance/rest.js";
import type { StrategySpec } from "../schemas.js";
import { bollinger, ema, macd, rsi, sma, type Series } from "./indicators.js";

/**
 * Bar-by-bar backtest of a StrategySpec, the same rules as frontend/src/lib/backtest.ts so a
 * result quoted by the analyst matches what the Strategy Tester shows: signals on a bar's close,
 * filled at the next bar's open; stop checked before take inside one bar; a position still open
 * at the end closes at the last close.
 */

export interface BacktestTrade {
  side: "long" | "short";
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  exitReason: "signal" | "stop" | "take" | "end";
  pnl: number;
  pnlPct: number;
}

export interface BacktestStats {
  netProfit: number;
  netProfitPct: number;
  trades: number;
  winRate: number;
  /** null when there were no losing trades. */
  profitFactor: number | null;
  maxDrawdownPct: number;
  buyHoldPct: number;
  avgTradePct: number;
  fees: number;
}

export interface BacktestResult {
  trades: BacktestTrade[];
  stats: BacktestStats;
}

type Signal = "long" | "short" | null;

const at = (s: Series | number, i: number) => (typeof s === "number" ? s : s[i]);

function crossed(a: Series, b: Series | number, i: number, dir: 1 | -1) {
  if (i < 1) return false;
  const a0 = a[i - 1];
  const a1 = a[i];
  const b0 = at(b, i - 1);
  const b1 = at(b, i);
  if (a0 == null || a1 == null || b0 == null || b1 == null) return false;
  return dir > 0 ? a0 <= b0 && a1 > b1 : a0 >= b0 && a1 < b1;
}

function signals(candles: readonly Candle[], spec: StrategySpec): Signal[] {
  const closes = candles.map((c) => c.close);
  let up: (i: number) => boolean;
  let down: (i: number) => boolean;
  switch (spec.strategy) {
    case "maCross": {
      const ma = spec.params.type === "ema" ? ema : sma;
      const fast = ma(closes, spec.params.fast);
      const slow = ma(closes, spec.params.slow);
      up = (i) => crossed(fast, slow, i, 1);
      down = (i) => crossed(fast, slow, i, -1);
      break;
    }
    case "rsiReversion": {
      const r = rsi(closes, spec.params.period);
      up = (i) => crossed(r, spec.params.oversold, i, 1);
      down = (i) => crossed(r, spec.params.overbought, i, -1);
      break;
    }
    case "macdCross": {
      const m = macd(closes, spec.params.fast, spec.params.slow, spec.params.signal);
      up = (i) => crossed(m.macd, m.signal, i, 1);
      down = (i) => crossed(m.macd, m.signal, i, -1);
      break;
    }
    case "bbReversion": {
      const b = bollinger(closes, spec.params.period, spec.params.mult);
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

export function runBacktest(candles: readonly Candle[], spec: StrategySpec, capital = 10_000): BacktestResult {
  const sig = signals(candles, spec);
  const fee = spec.feePct / 100;
  const trades: BacktestTrade[] = [];
  const equity: number[] = [];
  let cash = capital;
  let pos: Position | null = null;
  let pending: "long" | "short" | "exit" | null = null;
  let fees = 0;

  const open = (side: Position["side"], price: number, time: number): Position => {
    const notional = (cash * spec.sizePct) / 100;
    const f = notional * fee;
    cash += side === "long" ? -(notional + f) : notional - f;
    fees += f;
    return { side, qty: notional / price, entryPrice: price, entryTime: time, entryFee: f, notional };
  };

  const close = (p: Position, price: number, time: number, reason: BacktestTrade["exitReason"]) => {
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
      pnl,
      pnlPct: p.notional > 0 ? (pnl / p.notional) * 100 : 0,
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
      const stop = spec.stopPct > 0 ? pos.entryPrice * (1 + ((long ? -1 : 1) * spec.stopPct) / 100) : null;
      const take = spec.takePct > 0 ? pos.entryPrice * (1 + ((long ? 1 : -1) * spec.takePct) / 100) : null;
      let exit: [number, BacktestTrade["exitReason"]] | null = null;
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
      if (spec.direction === "both" && pos?.side !== "short") pending = "short";
      else if (spec.direction === "long" && pos?.side === "long") pending = "exit";
    }

    equity.push(pos == null ? cash : pos.side === "long" ? cash + pos.qty * c.close : cash - pos.qty * c.close);
  }

  const last = candles[candles.length - 1];
  if (pos && last) {
    close(pos, last.close, last.time, "end");
    equity[equity.length - 1] = cash;
  }

  return { trades, stats: stats(trades, equity, capital, fees, candles) };
}

function stats(trades: BacktestTrade[], equity: number[], capital: number, fees: number, candles: readonly Candle[]): BacktestStats {
  const final = equity.length ? equity[equity.length - 1] : capital;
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
  let maxDrawdownPct = 0;
  for (const value of equity) {
    peak = Math.max(peak, value);
    maxDrawdownPct = Math.max(maxDrawdownPct, ((peak - value) / peak) * 100);
  }
  const first = candles[0];
  const last = candles[candles.length - 1];
  return {
    netProfit: final - capital,
    netProfitPct: ((final - capital) / capital) * 100,
    trades: trades.length,
    winRate: trades.length ? (wins / trades.length) * 100 : 0,
    profitFactor: grossLoss === 0 ? null : grossProfit / grossLoss,
    maxDrawdownPct,
    buyHoldPct: first && last ? (last.close / first.close - 1) * 100 : 0,
    avgTradePct: trades.length ? trades.reduce((sum, t) => sum + t.pnlPct, 0) / trades.length : 0,
    fees,
  };
}
