/**
 * Rewind paper trading: pure helpers on top of lib/paper.ts (unit tested).
 * Inside a bar the price is assumed to travel open → nearer extreme → farther
 * extreme → close, so stops and limits fill in a plausible order.
 */
import * as paper from "../../../lib/paper";
import type { Candle } from "../../../lib/types";

export const SPEEDS = [1, 2, 3, 5, 10] as const;
export type Speed = (typeof SPEEDS)[number];

export const REPLAY_BALANCE = 10_000;

/** The next speed up (dir 1) or down (dir -1), stopping at the ends. */
export function nextSpeed(speed: Speed, dir: 1 | -1): Speed {
  const i = SPEEDS.indexOf(speed);
  return SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, (i < 0 ? 0 : i) + dir))];
}

/** Price path through a bar: an up bar dips first, a down bar spikes first. */
export function barPath(c: Candle): number[] {
  return c.close >= c.open ? [c.open, c.low, c.high, c.close] : [c.open, c.high, c.low, c.close];
}

/** Prices the account reacts to on `symbol`: working orders and the position's stop / target. */
function levels(acc: paper.PaperAccount, symbol: string): number[] {
  const out = acc.orders.filter((o) => o.symbol === symbol).map((o) => o.price);
  const pos = acc.positions[symbol];
  if (pos?.sl != null) out.push(pos.sl);
  if (pos?.tp != null) out.push(pos.tp);
  return out;
}

/**
 * Runs one replayed bar through the account's working orders and stop-loss /
 * take-profit. Price moves continuously along the path, so a level crossed
 * mid-move fills at the level; only a gap at the open fills beyond it.
 */
export function runBar(acc: paper.PaperAccount, symbol: string, bar: Candle): paper.Result {
  let account = acc;
  const events: paper.PaperEvent[] = [];
  const feed = (price: number) => {
    const r = paper.onPrice(account, symbol, price, bar.time * 1000);
    account = r.account;
    events.push(...r.events);
  };
  const path = barPath(bar);
  feed(path[0]);
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const crossed = levels(account, symbol)
      .filter((l) => (l - a) * (l - b) < 0)
      .sort((x, y) => (b > a ? x - y : y - x));
    for (const l of crossed) feed(l);
    feed(b);
  }
  return { account, events };
}

export interface EquityPoint {
  /** Bar open time, unix seconds. */
  time: number;
  equity: number;
}

export interface ReplayStats {
  bars: number;
  /** Closed round trips (fills that realized P&L). */
  trades: number;
  wins: number;
  losses: number;
  /** Percent, NaN with no trades. */
  winRate: number;
  /** Realized + unrealized P&L after all fees. */
  net: number;
  returnPct: number;
  fees: number;
  maxDrawdownPct: number;
  buyHoldPct: number;
  /** Best / worst closed trade, net of its closing fee. */
  best: number | null;
  worst: number | null;
  startBalance: number;
  endEquity: number;
}

export function replayStats(acc: paper.PaperAccount, equity: readonly EquityPoint[], firstPrice: number, lastPrice: number, bars: number): ReplayStats {
  const closes = acc.fills.filter((f) => f.pnl !== 0).map((f) => f.pnl - f.fee);
  const wins = closes.filter((p) => p > 0).length;
  const fees = acc.fills.reduce((s, f) => s + f.fee, 0);
  const endEquity = equity.at(-1)?.equity ?? acc.balance;
  let peak = acc.startBalance;
  let maxDd = 0;
  for (const p of equity) {
    peak = Math.max(peak, p.equity);
    maxDd = Math.max(maxDd, peak > 0 ? ((peak - p.equity) / peak) * 100 : 0);
  }
  return {
    bars,
    trades: closes.length,
    wins,
    losses: closes.length - wins,
    winRate: closes.length ? (wins / closes.length) * 100 : NaN,
    net: endEquity - acc.startBalance,
    returnPct: ((endEquity - acc.startBalance) / acc.startBalance) * 100,
    fees,
    maxDrawdownPct: maxDd,
    buyHoldPct: firstPrice > 0 ? ((lastPrice - firstPrice) / firstPrice) * 100 : 0,
    best: closes.length ? Math.max(...closes) : null,
    worst: closes.length ? Math.min(...closes) : null,
    startBalance: acc.startBalance,
    endEquity,
  };
}

/** At most `max` evenly spaced values, always keeping the first and the last. */
export function downsample(values: readonly number[], max: number): number[] {
  if (values.length <= max) return values.slice();
  const out: number[] = [];
  for (let i = 0; i < max; i++) out.push(values[Math.round((i * (values.length - 1)) / (max - 1))]);
  return out;
}

/** Merges candle lists by open time (later lists win), oldest first. */
export function mergeCandles(...lists: readonly (readonly Candle[])[]): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const list of lists) for (const c of list) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
