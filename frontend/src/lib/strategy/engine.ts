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
 *   stop fills included. Take-profit is a resting limit order: no slippage, and
 *   it pays the maker rate (`makerCommissionPct`) when one is set.
 * - Funding (perpetual futures): with `funding` set, every position open at a
 *   funding time pays or receives position value × rate. With settled history,
 *   every settled row is a funding time (venues settle every 8, 4 or 1 hours);
 *   elsewhere 00:00, 08:00 and 16:00 UTC by default. Longs pay a positive rate,
 *   shorts receive it. A position counts from its real fill (a bar's close for
 *   close fills).
 * - Intrabar ordering: only OHLC is known, so when a bar touches both the stop
 *   and the target, the stop is assumed to fill first (the cautious case). A
 *   bar that gaps through a level fills at its open. Trailing stops ratchet on
 *   each bar's close of business (using that bar's high/low), so they can only
 *   trigger from the next bar on. When an asset carries finer candles
 *   (`intrabar`), stops, targets and trailing stops are walked through those
 *   finer candles in time order instead, which settles most stop-or-target bars.
 * - Leverage: total exposure never exceeds equity × `leverage` (1x by default);
 *   orders are scaled down to fit. Above 1x the account can be liquidated: a
 *   position is closed (reason "liquidation") when its price reaches the level
 *   where account equity falls to the maintenance margin.
 * - Pyramiding: `pyramiding` extra same-side entries may add to an open
 *   position (0 = none). Each entry is its own trade; all of them share the
 *   first entry's stop, target and trailing stop and close together.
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
  /** Total quantity over all entries. */
  qty: number;
  /** Average entry price over all entries. */
  entryPrice: number;
  /** Time of the first entry. */
  entryTime: number;
  /** Bars held so far since the first entry (0 on the entry bar). */
  bars: number;
  /** Entries in the position (1 + pyramided adds). */
  entries: number;
  stop: number | null;
  take: number | null;
  /** Price at which the account would be liquidated (leverage above 1x only). */
  liquidation: number | null;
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
  /**
   * Optional finer candles (oldest first) covering the same period, for intrabar precision:
   * stops and targets are then checked candle by candle inside each bar.
   */
  intrabar?: Candle[];
}

/** One settled funding rate: unix seconds and percent of position value. */
export interface FundingRate {
  time: number;
  ratePct: number;
}

export interface FundingConfig {
  /** Estimated rate per funding time, percent of position value; longs pay when it is positive. */
  ratePct: number;
  /** Seconds between funding times, aligned to 00:00 UTC. Default 8 hours. */
  intervalSec?: number;
  /** Settled rates per symbol; used for the funding times they cover, the estimate elsewhere. */
  history?: Record<string, readonly FundingRate[]>;
}

export interface EngineConfig {
  capital: number;
  /** Percent of traded value per side for market orders and stops (taker). */
  commissionPct: number;
  /** Percent of traded value for take-profit limit fills (maker). Defaults to `commissionPct`. */
  makerCommissionPct?: number;
  slippageBps: number;
  slippageTicks: number;
  fill: FillModel;
  /** Unix seconds. Earlier bars only warm up indicators: no trading, no equity points. */
  startTime?: number;
  /** Close positions still open after the last bar (reason "end") instead of reporting them as open. */
  closeAtEnd?: boolean;
  /** Exposure cap as a multiple of equity (default 1). Above 1 liquidations are simulated. */
  leverage?: number;
  /** Maintenance margin, percent of position value (default 0.5); only used above 1x. */
  maintenancePct?: number;
  /** Extra same-side entries allowed on an open position (default 0). */
  pyramiding?: number;
  /** Perpetual-futures funding; none when absent. */
  funding?: FundingConfig;
}

export const DEFAULT_MAINTENANCE_PCT = 0.5;
export const FUNDING_INTERVAL_SEC = 8 * 3600;

export type ExitReason = "signal" | "stop" | "take" | "trail" | "liquidation" | "end";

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
  /** Net of commission and funding. */
  pnl: number;
  /** P&L relative to the entry value, in percent. */
  pnlPct: number;
  /** Commission paid (entry and exit). */
  fees: number;
  /** Funding paid while held (negative when received); 0 or absent without funding. */
  funding?: number;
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
  /** Unrealized P&L at the mark, net of the entry commission and funding (no exit costs). */
  pnl: number;
  pnlPct: number;
  /** Commission paid so far (entry side only). */
  fees: number;
  /** Funding paid so far (negative when received). */
  funding?: number;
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
  /** Net funding paid (negative when received). */
  funding?: number;
  /** Positions closed by liquidation (each counts once, however many entries it had). */
  liquidations?: number;
  /** Bars that touched both a stop and a target and were settled with finer candles. */
  intrabarBars?: number;
}

interface Lot {
  qty: number;
  entryPrice: number;
  entryTime: number;
  /** When the position was really filled (the bar's close for close fills): funding counts from here. */
  heldFrom: number;
  entryFee: number;
  entryIndex: number;
  entryReason: string;
  /** Most favorable and most adverse prices seen while held (for MFE / MAE). */
  best: number;
  worst: number;
  funding: number;
}

interface Position {
  side: Side;
  lots: Lot[];
  stop: number | null;
  take: number | null;
  trail: EntryOrder["trail"] | null;
  /** Highest high (long) / lowest low (short) since entry. */
  extreme: number;
  trailStop: number | null;
}

interface AssetState {
  data: AssetData;
  /** Next candle index to process. */
  next: number;
  last: number | null;
  pos: Position | null;
  pending: Order | null;
  /** Next finer candle to look at. */
  sub: number;
  /** Time up to which funding has been settled. */
  fundedTo: number | null;
}

const qtyOf = (p: Position) => p.lots.reduce((s, l) => s + l.qty, 0);
const avgPriceOf = (p: Position) => {
  const q = qtyOf(p);
  return q > 0 ? p.lots.reduce((s, l) => s + l.qty * l.entryPrice, 0) / q : p.lots[0].entryPrice;
};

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

/**
 * Adverse move (percent of the entry price) that liquidates a single position using all of the
 * account's buying power at `leverage` with `maintenancePct` maintenance margin, ignoring fees. The
 * nearer of the long and short cases. Null at 1x and below, where the engine never liquidates.
 */
export function liquidationDistancePct(leverage: number, maintenancePct = DEFAULT_MAINTENANCE_PCT): number | null {
  if (!(leverage > 1)) return null;
  const m = maintenancePct / 100;
  const long = 1 - (1 - 1 / leverage) / (1 - m);
  const short = (1 + 1 / leverage) / (1 + m) - 1;
  return Math.max(0, Math.min(long, short) * 100);
}

/** Rate (percent) for the funding time `time`: a settled rate within one interval before it, else the estimate. */
export function fundingRateAt(history: readonly FundingRate[] | undefined, time: number, intervalSec: number, fallbackPct: number): number {
  if (!history?.length) return fallbackPct;
  let lo = 0;
  let hi = history.length - 1;
  if (history[0].time > time) return fallbackPct;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (history[mid].time <= time) lo = mid;
    else hi = mid - 1;
  }
  return time - history[lo].time < intervalSec ? history[lo].ratePct : fallbackPct;
}

/**
 * Typical spacing (seconds) between settled funding rows: the median gap, so a missing row or two
 * doesn't skew it. Null with fewer than two rows.
 */
export function fundingSpacing(history: readonly FundingRate[] | undefined): number | null {
  if (!history || history.length < 2) return null;
  const gaps: number[] = [];
  for (let i = 1; i < history.length; i++) {
    const g = history[i].time - history[i - 1].time;
    if (g > 0) gaps.push(g);
  }
  if (!gaps.length) return null;
  gaps.sort((a, b) => a - b);
  return Math.max(60, gaps[gaps.length >> 1]);
}

/**
 * The funding payments due in (from, to]. Where settled history covers the span, one payment per
 * settled row (so venues that settle every 4 h or every hour are charged every time they really
 * did); outside it, a grid of the history's own spacing (or `intervalSec`) aligned to 00:00 UTC at
 * the estimated rate.
 */
export function fundingEvents(
  history: readonly FundingRate[] | undefined,
  from: number,
  to: number,
  intervalSec: number,
  fallbackPct: number,
): FundingRate[] {
  const out: FundingRate[] = [];
  if (!(to > from)) return out;
  const iv = Math.max(60, fundingSpacing(history) ?? intervalSec);
  const first = history?.length ? history[0].time : Infinity;
  const last = history?.length ? history[history.length - 1].time : -Infinity;
  const grid = (lo: number, hi: number) => {
    // Grid times in (lo, hi].
    for (let f = Math.floor(lo / iv) * iv + iv; f <= hi; f += iv) out.push({ time: f, ratePct: fallbackPct });
  };
  if (!history?.length) {
    grid(from, to);
    return out;
  }
  // Before the history starts: the estimate on the grid.
  if (from < first) grid(from, Math.min(to, first - 1));
  // Inside it: each settled row.
  for (const h of history) if (h.time > from && h.time <= to) out.push({ time: h.time, ratePct: h.ratePct });
  // After the last settled row: the estimate on the grid.
  if (to > last) grid(Math.max(from, last), to);
  return out.sort((a, b) => a.time - b.time);
}

export function runEngine(assets: AssetData[], strategy: Strategy, cfg: EngineConfig): EngineResult {
  const taker = cfg.commissionPct / 100;
  const maker = (cfg.makerCommissionPct ?? cfg.commissionPct) / 100;
  const leverage = Math.max(1, Number.isFinite(cfg.leverage) ? cfg.leverage! : 1);
  const mmr = leverage > 1 ? Math.max(0, cfg.maintenancePct ?? DEFAULT_MAINTENANCE_PCT) / 100 : 0;
  const pyramiding = Math.max(0, Math.floor(cfg.pyramiding ?? 0));
  const fundingCfg = cfg.funding;
  const fundingIv = Math.max(60, fundingCfg?.intervalSec ?? FUNDING_INTERVAL_SEC);
  const startTime = cfg.startTime ?? -Infinity;
  const states: AssetState[] = assets.map((data) => ({ data, next: 0, last: null, pos: null, pending: null, sub: 0, fundedTo: null }));
  const trades: Trade[] = [];
  const equity: EquityPoint[] = [];
  let cash = cfg.capital;
  let fees = 0;
  let slippage = 0;
  let funding = 0;
  let liquidations = 0;
  let intrabarBars = 0;
  let exposedBars = 0;

  const slip = (price: number, buy: boolean, tick: number) => {
    const out = buy ? price * (1 + cfg.slippageBps / 1e4) + cfg.slippageTicks * tick : price * (1 - cfg.slippageBps / 1e4) - cfg.slippageTicks * tick;
    return Math.max(out, tick, Number.EPSILON);
  };
  const markValue = (st: AssetState) => (st.pos && st.last != null ? (st.pos.side === "long" ? 1 : -1) * qtyOf(st.pos) * st.last : 0);
  const equityNow = () => states.reduce((sum, st) => sum + markValue(st), cash);
  const grossExposure = () => states.reduce((sum, st) => (!st.pos || st.last == null ? sum : sum + qtyOf(st.pos) * st.last), 0);

  /**
   * Price of `st`'s position at which account equity meets the maintenance margin, other
   * positions held at their last marks. Null at 1x or when no positive price gets there.
   */
  const liquidationPrice = (st: AssetState): number | null => {
    const p = st.pos;
    if (!p || leverage <= 1) return null;
    let otherEquity = cash;
    let otherMargin = 0;
    for (const o of states) {
      if (o === st || !o.pos || o.last == null) continue;
      const v = qtyOf(o.pos) * o.last;
      otherEquity += (o.pos.side === "long" ? 1 : -1) * v;
      otherMargin += mmr * v;
    }
    const q = qtyOf(p);
    if (!(q > 0)) return null;
    const price = p.side === "long" ? (otherMargin - otherEquity) / (q * (1 - mmr)) : (otherEquity - otherMargin) / (q * (1 + mmr));
    return price > 0 && Number.isFinite(price) ? price : null;
  };

  const level = (l: Level, fill: number, side: Side, sign: 1 | -1) => {
    // sign -1 = stop side (below a long), +1 = target side.
    const dir = (side === "long" ? 1 : -1) * sign;
    if (l.kind === "price") return l.value;
    const dist = l.kind === "pct" ? (fill * l.value) / 100 : l.value;
    return fill + dir * dist;
  };

  /** Records a price the position traded through, for its excursions. */
  const touch = (p: Position, price: number) => {
    for (const lot of p.lots) {
      if (p.side === "long") {
        lot.best = Math.max(lot.best, price);
        lot.worst = Math.min(lot.worst, price);
      } else {
        lot.best = Math.min(lot.best, price);
        lot.worst = Math.max(lot.worst, price);
      }
    }
  };
  const excursions = (side: Side, lot: Lot) => {
    const dir = side === "long" ? 1 : -1;
    return {
      mfePct: Math.max(0, (dir * (lot.best - lot.entryPrice) * 100) / lot.entryPrice),
      maePct: Math.min(0, (dir * (lot.worst - lot.entryPrice) * 100) / lot.entryPrice),
    };
  };

  const close = (st: AssetState, rawPrice: number, time: number, index: number, reason: ExitReason, slipped: boolean, note?: string, feeRate = taker) => {
    const p = st.pos!;
    touch(p, rawPrice);
    const long = p.side === "long";
    const price = slipped ? slip(rawPrice, !long, st.data.tickSize) : rawPrice;
    for (const lot of p.lots) {
      slippage += Math.abs(price - rawPrice) * lot.qty;
      const value = lot.qty * price;
      const f = value * feeRate;
      cash += long ? value - f : -(value + f);
      fees += f;
      const gross = (long ? price - lot.entryPrice : lot.entryPrice - price) * lot.qty;
      const pnl = gross - lot.entryFee - f - lot.funding;
      trades.push({
        symbol: st.data.symbol,
        side: p.side,
        entryTime: lot.entryTime,
        entryPrice: lot.entryPrice,
        exitTime: time,
        exitPrice: price,
        exitReason: reason,
        entryReason: lot.entryReason,
        ...(note ? { exitNote: note } : {}),
        qty: lot.qty,
        pnl,
        pnlPct: (pnl / (lot.qty * lot.entryPrice)) * 100,
        fees: lot.entryFee + f,
        ...(fundingCfg ? { funding: lot.funding } : {}),
        bars: index - lot.entryIndex,
        ...excursions(p.side, lot),
      });
    }
    if (reason === "liquidation") liquidations++;
    st.pos = null;
  };

  const open = (st: AssetState, o: EntryOrder, rawPrice: number, time: number, index: number, heldFrom = time) => {
    const existing = st.pos && st.pos.side === o.side ? st.pos : null;
    // Pyramiding: the first entry plus up to `pyramiding` adds.
    if (existing && existing.lots.length > pyramiding) return;
    const price = slip(rawPrice, o.side === "long", st.data.tickSize);
    let validStop: number | null = null;
    let take: number | null = null;
    if (existing) {
      // Adds keep the position's levels; size risk against its stop when it is still on the right side.
      const s = existing.stop;
      validStop = s != null && (o.side === "long" ? s < price : s > price) ? s : null;
    } else {
      const stop = o.stop ? level(o.stop, price, o.side, -1) : null;
      validStop = stop != null && stop > 0 && (o.side === "long" ? stop < price : stop > price) ? stop : null;
      if (o.take) {
        take =
          o.take.kind === "rr"
            ? validStop == null
              ? null
              : price + (o.side === "long" ? 1 : -1) * Math.abs(price - validStop) * o.take.value
            : level(o.take, price, o.side, 1);
        if (take != null && (take <= 0 || (o.side === "long" ? take <= price : take >= price))) take = null;
      }
    }

    const eq = equityNow();
    let notional: number;
    if (o.sizing.type === "fixed") notional = o.sizing.value;
    else if (o.sizing.type === "riskPercent" && validStop != null) {
      notional = ((eq * o.sizing.value) / 100 / Math.abs(price - validStop)) * price;
    } else notional = ((eq * Math.min(o.sizing.value, 100)) / 100) * leverage;
    // Exposure cap: all positions together can't exceed equity × leverage (fees included).
    notional = Math.min(notional, Math.max(0, eq * leverage - grossExposure()) / (1 + taker));
    const qty = notional / price;
    if (!(qty > 0) || !Number.isFinite(qty)) return;

    slippage += Math.abs(price - rawPrice) * qty;
    const f = notional * taker;
    cash += o.side === "long" ? -(notional + f) : notional - f;
    fees += f;
    const lot: Lot = {
      qty,
      entryPrice: price,
      entryTime: time,
      heldFrom,
      entryFee: f,
      entryIndex: index,
      entryReason: o.reason || (existing ? (o.side === "long" ? "Long add" : "Short add") : o.side === "long" ? "Long entry" : "Short entry"),
      best: price,
      worst: price,
      funding: 0,
    };
    if (existing) {
      existing.lots.push(lot);
      return;
    }
    st.pos = { side: o.side, lots: [lot], stop: validStop, take, trail: o.trail ?? null, extreme: price, trailStop: null };
  };

  /** `heldFrom`: when the fill really happens (a bar's close for close fills), for funding. */
  const execute = (st: AssetState, o: Order, price: number, time: number, index: number, heldFrom = time) => {
    const p = st.pos;
    if (o.type === "exit") {
      if (p) close(st, price, time, index, "signal", true, o.reason);
      return;
    }
    if (p && p.side !== o.side) close(st, price, time, index, "signal", true, `Reversed: ${o.reason || (o.side === "long" ? "long entry" : "short entry")}`);
    open(st, o, price, time, index, heldFrom);
  };

  /**
   * Settles funding for every funding time in (last settled, `upTo`]; positions pay at `price`
   * (the bar's open, or its close just before a close fill). A lot only pays for funding times
   * after it was really filled.
   */
  const settleFunding = (st: AssetState, upTo: number, price: number) => {
    if (!fundingCfg) return;
    const from = st.fundedTo;
    if (from != null && upTo <= from) return;
    st.fundedTo = upTo;
    const p = st.pos;
    if (!p || from == null) return;
    const dir = p.side === "long" ? 1 : -1;
    const history = fundingCfg.history?.[st.data.symbol];
    for (const ev of fundingEvents(history, from, upTo, fundingIv, fundingCfg.ratePct)) {
      const rate = ev.ratePct / 100;
      for (const lot of p.lots) {
        if (lot.heldFrom >= ev.time) continue;
        const paid = dir * lot.qty * price * rate;
        lot.funding += paid;
        cash -= paid;
        funding += paid;
      }
    }
  };

  /** When bar `i` closes: the next bar's open, or one bar length after its own open for the last bar. */
  const closeTimeOf = (st: AssetState, i: number) => {
    const cs = st.data.candles;
    if (cs[i + 1]) return cs[i + 1].time;
    return i > 0 ? cs[i].time + (cs[i].time - cs[i - 1].time) : cs[i].time;
  };

  /** One risk check against a price range (a bar, or one finer candle inside it); exits are stamped `time`. */
  const riskStep = (st: AssetState, c: Pick<Candle, "open" | "high" | "low">, time: number, index: number) => {
    const p = st.pos;
    if (!p) return;
    const long = p.side === "long";
    const liq = liquidationPrice(st);
    const stops = [p.stop, p.trailStop, liq].filter((v): v is number => v != null);
    const stopLevel = stops.length ? (long ? Math.max(...stops) : Math.min(...stops)) : null;
    if (stopLevel != null && (long ? c.low <= stopLevel : c.high >= stopLevel)) {
      const reason: ExitReason =
        stopLevel === p.stop ? "stop" : p.trailStop != null && stopLevel === p.trailStop ? "trail" : liq != null && stopLevel === liq ? "liquidation" : "stop";
      const note = reason === "liquidation" ? `Equity fell to the ${(mmr * 100).toFixed(2)}% maintenance margin at ${leverage}x` : undefined;
      close(st, long ? Math.min(c.open, stopLevel) : Math.max(c.open, stopLevel), time, index, reason, true, note);
      return;
    }
    if (p.take != null && (long ? c.high >= p.take : c.low <= p.take)) {
      // The stop was not hit, so the range's adverse extreme happened while held.
      touch(p, long ? c.low : c.high);
      close(st, long ? Math.max(c.open, p.take) : Math.min(c.open, p.take), time, index, "take", false, undefined, maker);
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

  /** Finer candles inside bar `i` of `st` (empty when there are none). */
  const subBars = (st: AssetState, c: Candle, i: number): Candle[] => {
    const fine = st.data.intrabar;
    if (!fine?.length) return [];
    const candles = st.data.candles;
    const end = candles[i + 1]?.time ?? c.time + (i > 0 ? c.time - candles[i - 1].time : 60);
    while (st.sub < fine.length && fine[st.sub].time < c.time) st.sub++;
    const out: Candle[] = [];
    let k = st.sub;
    while (k < fine.length && fine[k].time < end) out.push(fine[k++]);
    st.sub = k;
    return out;
  };

  /** Stop / target / trailing checks against a bar's range (or its finer candles), then ratchet the trail. */
  const manageRisk = (st: AssetState, c: Candle, index: number) => {
    const p = st.pos;
    if (!p) return;
    const subs = subBars(st, c, index);
    if (subs.length === 0) return riskStep(st, c, c.time, index);
    const long = p.side === "long";
    const liq = liquidationPrice(st);
    const stops = [p.stop, p.trailStop, liq].filter((v): v is number => v != null);
    const stopLevel = stops.length ? (long ? Math.max(...stops) : Math.min(...stops)) : null;
    const stopHit = stopLevel != null && (long ? c.low <= stopLevel : c.high >= stopLevel);
    const takeHit = p.take != null && (long ? c.high >= p.take : c.low <= p.take);
    if (stopHit && takeHit) intrabarBars++;
    for (const s of subs) {
      if (!st.pos) break;
      riskStep(st, s, c.time, index);
    }
  };

  const view = (st: AssetState, index: number): PositionView | null => {
    const p = st.pos;
    if (!p) return null;
    const avg = avgPriceOf(p);
    const qty = qtyOf(p);
    const last = st.last ?? avg;
    const stops = [p.stop, p.trailStop].filter((v): v is number => v != null);
    return {
      side: p.side,
      qty,
      entryPrice: avg,
      entryTime: p.lots[0].entryTime,
      bars: index - p.lots[0].entryIndex,
      entries: p.lots.length,
      stop: stops.length ? (p.side === "long" ? Math.max(...stops) : Math.min(...stops)) : null,
      take: p.take,
      liquidation: liquidationPrice(st),
      unrealized: (p.side === "long" ? last - avg : avg - last) * qty,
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
        settleFunding(st, c.time, c.open);
        if (st.pending) execute(st, st.pending, c.open, c.time, i);
        st.pending = null;
        manageRisk(st, c, i);
      } else st.fundedTo = c.time;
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
        if (cfg.fill === "close") {
          // The fill happens at the bar's close: a position closed there still paid the funding
          // times inside this bar, and a new one pays none of them.
          const closeAt = closeTimeOf(st, i);
          settleFunding(st, closeAt, st.data.candles[i].close);
          execute(st, order, st.data.candles[i].close, time, i, closeAt);
        } else st.pending = order;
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
    for (const lot of p.lots) {
      const pnl = (p.side === "long" ? lastBar.close - lot.entryPrice : lot.entryPrice - lastBar.close) * lot.qty - lot.entryFee - lot.funding;
      openTrades.push({
        symbol: st.data.symbol,
        side: p.side,
        entryTime: lot.entryTime,
        entryPrice: lot.entryPrice,
        entryReason: lot.entryReason,
        qty: lot.qty,
        markTime: lastBar.time,
        markPrice: lastBar.close,
        pnl,
        pnlPct: (pnl / (lot.qty * lot.entryPrice)) * 100,
        fees: lot.entryFee,
        ...(fundingCfg ? { funding: lot.funding } : {}),
        bars: n - 1 - lot.entryIndex,
        ...excursions(p.side, lot),
      });
    }
  }
  // Closed positions settle in cash; open ones are marked at the last close.
  if (equity.length) equity[equity.length - 1].value = equityNow();

  return {
    symbols: assets.map((a) => a.symbol),
    capital: cfg.capital,
    trades,
    open: openTrades,
    equity,
    benchmark: benchmark(assets, cfg.capital, startTime),
    exposedBars,
    fees,
    slippage,
    funding,
    liquidations,
    intrabarBars,
  };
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
