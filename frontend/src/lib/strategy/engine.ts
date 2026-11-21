import type { Candle } from "../types";
import type { Side, Sizing } from "./spec";

/**
 * Bar-by-bar backtest engine for one or more symbols sharing one cash account.
 *
 * Realism rules (also shown in the UI):
 * - No lookahead: a strategy sees bars up to and including the current one and
 *   decides on its close. With fill "nextOpen" the order fills at the next
 *   bar's open; with "close" it fills at the signal bar's close.
 * - Costs: commission (percent of traded value, each side) and slippage
 *   (basis points plus ticks, always against the trader) on every market fill,
 *   stop fills included. Take-profit is a limit order: no slippage.
 * - Intrabar ordering: only OHLC is known, so when a bar touches both the stop
 *   and the target, the stop is assumed to fill first (the cautious case). A
 *   bar that gaps through a level fills at its open. Trailing stops ratchet on
 *   each bar's close of business (using that bar's high/low), so they can only
 *   trigger from the next bar on.
 * - Leverage 1x: total exposure never exceeds equity; orders are scaled down.
 * - Positions still open at the end stay open: they are reported in `open`,
 *   marked at the last close (unrealized, no exit costs) and kept out of the
 *   closed-trade list. `closeAtEnd` flattens them instead (walk-forward folds).
 * - Every trade records why it opened (`entryReason`) and closed (`exitReason`
 *   plus an optional `exitNote`, e.g. the exit rule that fired).
 */

export type FillModel = "nextOpen" | "close";

/** A price level given relative to the fill price. "dist" is an absolute price distance. */
export type Level = { kind: "pct"; value: number } | { kind: "dist"; value: number } | { kind: "price"; value: number };
/** Take profit; "rr" is a multiple of the stop distance. */
export type TakeLevel = Level | { kind: "rr"; value: number };

export interface EntryOrder {
  type: "entry";
  side: Side;
  sizing: Sizing;
  stop?: Level;
  take?: TakeLevel;
  trail?: Exclude<Level, { kind: "price" }>;
  /** Why the position opens, e.g. the entry rule that fired. Shown in the trade log and CSV. */
  reason?: string;
}
export interface ExitOrder {
  type: "exit";
  /** Why the position closes, e.g. the exit rule that fired. */
  reason?: string;
}
export type Order = EntryOrder | ExitOrder;

export interface PositionView {
  side: Side;
  qty: number;
  entryPrice: number;
  entryTime: number;
  /** Bars held so far (0 on the entry bar). */
  bars: number;
  stop: number | null;
  take: number | null;
  unrealized: number;
}

export interface BarContext {
  asset: number;
  symbol: string;
  /** Index of the current (just closed) bar in `candles`. */
  index: number;
  candles: readonly Candle[];
  position: PositionView | null;
  equity: number;
  cash: number;
}

export interface Strategy {
  /** Called on each bar's close; return an order or nothing. */
  onBar(ctx: BarContext): Order | null | undefined | void;
}

export interface AssetData {
  symbol: string;
  candles: Candle[];
  /** Minimum price step, for tick slippage. */
  tickSize: number;
}

export interface EngineConfig {
  capital: number;
  /** Percent of traded value per side. */
  commissionPct: number;
  slippageBps: number;
  slippageTicks: number;
  fill: FillModel;
  /** Unix seconds. Earlier bars only warm up indicators: no trading, no equity points. */
  startTime?: number;
  /** Close positions still open after the last bar (reason "end") instead of reporting them as open. */
  closeAtEnd?: boolean;
}

export type ExitReason = "signal" | "stop" | "take" | "trail" | "end";

export interface Trade {
  symbol: string;
  side: Side;
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  exitReason: ExitReason;
  /** Why it opened (rule label, script reason). */
  entryReason: string;
  /** Detail for the exit, e.g. the exit rule or the reversing entry rule. */
  exitNote?: string;
  qty: number;
  pnl: number;
  /** P&L relative to the entry value, in percent. */
  pnlPct: number;
  fees: number;
  bars: number;
  /**
   * Best and worst price move while the position was held, in percent of the entry price
   * (max favorable / adverse excursion; mfePct >= 0 >= maePct). Measured on bar highs and lows,
   * bounded by the exit price on the exit bar, and following the engine's intrabar rule: on a
   * bar that hits the stop, the stop is assumed to come first, so that bar's favorable extreme is not counted.
   */
  mfePct: number;
  maePct: number;
}

/** A position still open after the last bar, marked at that bar's close. */
export interface OpenTrade {
  symbol: string;
  side: Side;
  entryTime: number;
  entryPrice: number;
  entryReason: string;
  qty: number;
  /** Time and close of the last bar, where the position is marked. */
  markTime: number;
  markPrice: number;
  /** Unrealized P&L at the mark, net of the entry commission (no exit costs). */
  pnl: number;
  pnlPct: number;
  /** Commission paid so far (entry side only). */
  fees: number;
  bars: number;
  /** Best and worst price move so far, as on `Trade`. */
  mfePct: number;
  maePct: number;
}

export interface EquityPoint {
  time: number;
  value: number;
}

export interface EngineResult {
  symbols: string[];
  capital: number;
  /** Closed trades, in the order they closed. */
  trades: Trade[];
  /** Positions still open after the last bar (empty with `closeAtEnd`). */
  open: OpenTrade[];
  equity: EquityPoint[];
  /** Equal-weight buy & hold of the same symbols and capital. */
  benchmark: EquityPoint[];
  /** Equity points with at least one open position. */
  exposedBars: number;
  fees: number;
  slippage: number;
}

interface Position {
  side: Side;
  qty: number;
  entryPrice: number;
  entryTime: number;
  entryFee: number;
  entryIndex: number;
  entryReason: string;
  stop: number | null;
  take: number | null;
  trail: EntryOrder["trail"] | null;
  /** Highest high (long) / lowest low (short) since entry. */
  extreme: number;
  trailStop: number | null;
  /** Most favorable and most adverse prices seen while held (for MFE / MAE). */
  best: number;
  worst: number;
}

interface AssetState {
  data: AssetData;
  /** Next candle index to process. */
  next: number;
  last: number | null;
  pos: Position | null;
  pending: Order | null;
}

/** Smallest price step seen in the closes (an estimate when the exchange's tick size is unknown). */
export function estimateTickSize(candles: readonly Candle[]): number {
  let decimals = 0;
  for (let i = Math.max(0, candles.length - 300); i < candles.length; i++) {
    for (const v of [candles[i].open, candles[i].close]) {
      const s = String(v);
      const d = s.includes("e-") ? Number(s.split("e-")[1]) : (s.split(".")[1]?.length ?? 0);
      decimals = Math.max(decimals, Math.min(d, 8));
    }
  }
  return 10 ** -decimals;
}

export function runEngine(assets: AssetData[], strategy: Strategy, cfg: EngineConfig): EngineResult {
  const fee = cfg.commissionPct / 100;
  const startTime = cfg.startTime ?? -Infinity;
  const states: AssetState[] = assets.map((data) => ({ data, next: 0, last: null, pos: null, pending: null }));
  const trades: Trade[] = [];
  const equity: EquityPoint[] = [];
  let cash = cfg.capital;
  let fees = 0;
  let slippage = 0;
  let exposedBars = 0;

  const slip = (price: number, buy: boolean, tick: number) => {
    const out = buy ? price * (1 + cfg.slippageBps / 1e4) + cfg.slippageTicks * tick : price * (1 - cfg.slippageBps / 1e4) - cfg.slippageTicks * tick;
    return Math.max(out, tick, Number.EPSILON);
  };
  const markValue = (st: AssetState) => (st.pos && st.last != null ? (st.pos.side === "long" ? 1 : -1) * st.pos.qty * st.last : 0);
  const equityNow = () => states.reduce((sum, st) => sum + markValue(st), cash);
  const grossExposure = (except: AssetState) =>
    states.reduce((sum, st) => (st === except || !st.pos || st.last == null ? sum : sum + st.pos.qty * st.last), 0);

  const level = (l: Level, fill: number, side: Side, sign: 1 | -1) => {
    // sign -1 = stop side (below a long), +1 = target side.
    const dir = (side === "long" ? 1 : -1) * sign;
    if (l.kind === "price") return l.value;
    const dist = l.kind === "pct" ? (fill * l.value) / 100 : l.value;
    return fill + dir * dist;
  };

  /** Records a price the position traded through, for its excursions. */
  const touch = (p: Position, price: number) => {
    if (p.side === "long") {
      p.best = Math.max(p.best, price);
      p.worst = Math.min(p.worst, price);
    } else {
      p.best = Math.min(p.best, price);
      p.worst = Math.max(p.worst, price);
    }
  };
  const excursions = (p: Position) => {
    const dir = p.side === "long" ? 1 : -1;
    return {
      mfePct: Math.max(0, (dir * (p.best - p.entryPrice) * 100) / p.entryPrice),
      maePct: Math.min(0, (dir * (p.worst - p.entryPrice) * 100) / p.entryPrice),
    };
  };

  const close = (st: AssetState, rawPrice: number, time: number, index: number, reason: ExitReason, slipped: boolean, note?: string) => {
    const p = st.pos!;
    touch(p, rawPrice);
    const buy = p.side === "short";
    const price = slipped ? slip(rawPrice, buy, st.data.tickSize) : rawPrice;
    slippage += Math.abs(price - rawPrice) * p.qty;
    const value = p.qty * price;
    const f = value * fee;
    cash += p.side === "long" ? value - f : -(value + f);
    fees += f;
    const gross = (p.side === "long" ? price - p.entryPrice : p.entryPrice - price) * p.qty;
    const pnl = gross - p.entryFee - f;
    trades.push({
      symbol: st.data.symbol,
      side: p.side,
      entryTime: p.entryTime,
      entryPrice: p.entryPrice,
      exitTime: time,
      exitPrice: price,
      exitReason: reason,
      entryReason: p.entryReason,
      ...(note ? { exitNote: note } : {}),
      qty: p.qty,
      pnl,
      pnlPct: (pnl / (p.qty * p.entryPrice)) * 100,
      fees: p.entryFee + f,
      bars: index - p.entryIndex,
      ...excursions(p),
    });
    st.pos = null;
  };

  const open = (st: AssetState, o: EntryOrder, rawPrice: number, time: number, index: number) => {
    const price = slip(rawPrice, o.side === "long", st.data.tickSize);
    const stop = o.stop ? level(o.stop, price, o.side, -1) : null;
    const validStop = stop != null && stop > 0 && (o.side === "long" ? stop < price : stop > price) ? stop : null;
    let take: number | null = null;
    if (o.take) {
      take =
        o.take.kind === "rr"
          ? validStop == null
            ? null
            : price + (o.side === "long" ? 1 : -1) * Math.abs(price - validStop) * o.take.value
          : level(o.take, price, o.side, 1);
      if (take != null && (take <= 0 || (o.side === "long" ? take <= price : take >= price))) take = null;
    }

    const eq = equityNow();
    let notional: number;
    if (o.sizing.type === "fixed") notional = o.sizing.value;
    else if (o.sizing.type === "riskPercent" && validStop != null) {
      notional = ((eq * o.sizing.value) / 100 / Math.abs(price - validStop)) * price;
    } else notional = (eq * Math.min(o.sizing.value, 100)) / 100;
    // 1x: this position plus the others can't exceed equity (fees included).
    notional = Math.min(notional, Math.max(0, eq - grossExposure(st)) / (1 + fee));
    const qty = notional / price;
    if (!(qty > 0) || !Number.isFinite(qty)) return;

    slippage += Math.abs(price - rawPrice) * qty;
    const f = notional * fee;
    cash += o.side === "long" ? -(notional + f) : notional - f;
    fees += f;
    st.pos = {
      side: o.side,
      qty,
      entryPrice: price,
      entryTime: time,
      entryFee: f,
      entryIndex: index,
      entryReason: o.reason || (o.side === "long" ? "Long entry" : "Short entry"),
      stop: validStop,
      take,
      trail: o.trail ?? null,
      extreme: price,
      trailStop: null,
      best: price,
      worst: price,
    };
  };

  const execute = (st: AssetState, o: Order, price: number, time: number, index: number) => {
    const p = st.pos;
    if (o.type === "exit") {
      if (p) close(st, price, time, index, "signal", true, o.reason);
      return;
    }
    if (p && p.side === o.side) return;
    if (p) close(st, price, time, index, "signal", true, `Reversed: ${o.reason || (o.side === "long" ? "long entry" : "short entry")}`);
    open(st, o, price, time, index);
  };

  /** Stop / target / trailing checks against a bar's range, then ratchet the trail. */
  const manageRisk = (st: AssetState, c: Candle, index: number) => {
    const p = st.pos;
    if (!p) return;
    const long = p.side === "long";
    const stops = [p.stop, p.trailStop].filter((v): v is number => v != null);
    const stopLevel = stops.length ? (long ? Math.max(...stops) : Math.min(...stops)) : null;
    if (stopLevel != null && (long ? c.low <= stopLevel : c.high >= stopLevel)) {
      const reason: ExitReason = p.trailStop != null && stopLevel === p.trailStop && stopLevel !== p.stop ? "trail" : "stop";
      close(st, long ? Math.min(c.open, stopLevel) : Math.max(c.open, stopLevel), c.time, index, reason, true);
      return;
    }
    if (p.take != null && (long ? c.high >= p.take : c.low <= p.take)) {
      // The stop was not hit, so the bar's adverse extreme happened while held.
      touch(p, long ? c.low : c.high);
      close(st, long ? Math.max(c.open, p.take) : Math.min(c.open, p.take), c.time, index, "take", false);
      return;
    }
    touch(p, c.high);
    touch(p, c.low);
    if (p.trail) {
      p.extreme = long ? Math.max(p.extreme, c.high) : Math.min(p.extreme, c.low);
      const dist = p.trail.kind === "pct" ? (p.extreme * p.trail.value) / 100 : p.trail.value;
      const next = long ? p.extreme - dist : p.extreme + dist;
      if (next > 0) p.trailStop = p.trailStop == null ? next : long ? Math.max(p.trailStop, next) : Math.min(p.trailStop, next);
    }
  };

  const view = (st: AssetState, index: number): PositionView | null => {
    const p = st.pos;
    if (!p) return null;
    const last = st.last ?? p.entryPrice;
    const stops = [p.stop, p.trailStop].filter((v): v is number => v != null);
    return {
      side: p.side,
      qty: p.qty,
      entryPrice: p.entryPrice,
      entryTime: p.entryTime,
      bars: index - p.entryIndex,
      stop: stops.length ? (p.side === "long" ? Math.max(...stops) : Math.min(...stops)) : null,
      take: p.take,
      unrealized: (p.side === "long" ? last - p.entryPrice : p.entryPrice - last) * p.qty,
    };
  };

  // Merge all timelines; each step processes every symbol that has a bar at that time.
  const times = [...new Set(assets.flatMap((a) => a.candles.map((c) => c.time)))].sort((a, b) => a - b);
  for (const time of times) {
    const active: [AssetState, number][] = [];
    for (const st of states) {
      const c = st.data.candles[st.next];
      if (c && c.time === time) active.push([st, st.next++]);
    }
    const trading = time >= startTime;

    for (const [st, i] of active) {
      const c = st.data.candles[i];
      if (trading) {
        if (st.pending) execute(st, st.pending, c.open, c.time, i);
        st.pending = null;
        manageRisk(st, c, i);
      }
      st.last = c.close;
    }
    if (!trading) continue;

    for (const [st, i] of active) {
      const order = strategy.onBar({
        asset: states.indexOf(st),
        symbol: st.data.symbol,
        index: i,
        candles: st.data.candles,
        position: view(st, i),
        equity: equityNow(),
        cash,
      });
      if (order) {
        if (cfg.fill === "close") execute(st, order, st.data.candles[i].close, time, i);
        else st.pending = order;
      }
    }

    equity.push({ time, value: equityNow() });
    if (states.some((st) => st.pos)) exposedBars++;
  }

  const openTrades: OpenTrade[] = [];
  for (const st of states) {
    const n = st.data.candles.length;
    const p = st.pos;
    if (!p || !n) continue;
    const lastBar = st.data.candles[n - 1];
    if (cfg.closeAtEnd) {
      close(st, lastBar.close, lastBar.time, n - 1, "end", true);
      continue;
    }
    const pnl = (p.side === "long" ? lastBar.close - p.entryPrice : p.entryPrice - lastBar.close) * p.qty - p.entryFee;
    openTrades.push({
      symbol: st.data.symbol,
      side: p.side,
      entryTime: p.entryTime,
      entryPrice: p.entryPrice,
      entryReason: p.entryReason,
      qty: p.qty,
      markTime: lastBar.time,
      markPrice: lastBar.close,
      pnl,
      pnlPct: (pnl / (p.qty * p.entryPrice)) * 100,
      fees: p.entryFee,
      bars: n - 1 - p.entryIndex,
      ...excursions(p),
    });
  }
  // Closed positions settle in cash; open ones are marked at the last close.
  if (equity.length) equity[equity.length - 1].value = equityNow();

  return { symbols: assets.map((a) => a.symbol), capital: cfg.capital, trades, open: openTrades, equity, benchmark: benchmark(assets, cfg.capital, startTime), exposedBars, fees, slippage };
}

function benchmark(assets: AssetData[], capital: number, startTime: number): EquityPoint[] {
  const firsts = assets.map((a) => a.candles.find((c) => c.time >= startTime)?.close);
  const live = assets.filter((_, k) => firsts[k] != null);
  if (live.length === 0) return [];
  const shares = assets.map((_, k) => (firsts[k] != null ? capital / live.length / firsts[k]! : 0));
  const last: number[] = firsts.map((f) => f ?? 0);
  const ptr = assets.map(() => 0);
  const times = [...new Set(assets.flatMap((a) => a.candles.filter((c) => c.time >= startTime).map((c) => c.time)))].sort((a, b) => a - b);
  return times.map((time) => {
    assets.forEach((a, k) => {
      while (ptr[k] < a.candles.length && a.candles[ptr[k]].time <= time) {
        if (a.candles[ptr[k]].time >= startTime) last[k] = a.candles[ptr[k]].close;
        ptr[k]++;
      }
    });
    return { time, value: shares.reduce((sum, s, k) => sum + s * last[k], 0) };
  });
}
