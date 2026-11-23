/**
 * Paper trading: a simulated cash account in one settlement currency (`currency`, USDT for new
 * accounts) with one net position per symbol (long or short, 1x — exposure can't exceed equity),
 * market / limit / stop orders and an optional stop-loss / take-profit bracket per position.
 * Only markets priced in the account's currency can be traded, so P&L never mixes currencies.
 *
 * Fills follow each market's trading calendar (lib/calendar.ts): while a session market is shut,
 * market orders and closes are refused and working orders wait for the next session. Crypto
 * trades around the clock.
 *
 * Everything here is pure: each action returns a new account plus the events
 * to announce, so the hook can keep state in React and the logic stays testable.
 */
import { calendarFor, isOpen, nextSession } from "./calendar";
import { exchangeClock } from "./calendarFormat";
import type { OrderLine } from "./drawings";
import { formatPrice, formatQty, formatSignedMoney } from "./format";
import { baseOf, CHARTS_ONLY_NOTE, currencyOf, isChartsOnly, isUnservedSymbol, UNSERVED_NOTE } from "./markets";

export type Side = "buy" | "sell";
export type OrderType = "market" | "limit" | "stop";

export interface PaperOrder {
  id: string;
  symbol: string;
  side: Side;
  type: "limit" | "stop";
  qty: number;
  price: number;
  /** Bracket for the position this order opens or adds to. */
  sl?: number;
  tp?: number;
  createdAt: number;
}

export interface PaperPosition {
  symbol: string;
  /** Positive for long, negative for short (base-asset units). */
  qty: number;
  avgPrice: number;
  sl?: number;
  tp?: number;
  openedAt: number;
}

export type FillReason = "market" | "limit" | "stop" | "sl" | "tp" | "close";

export interface PaperFill {
  id: string;
  symbol: string;
  side: Side;
  qty: number;
  price: number;
  fee: number;
  /** Profit or loss realized by this fill (before its fee); 0 when it only opens or adds. */
  pnl: number;
  reason: FillReason;
  time: number;
}

export interface PaperAccount {
  /** Settlement currency: balance, fees and P&L are in it, and only markets priced in it can be traded. */
  currency: string;
  startBalance: number;
  /** Cash: the starting balance plus realized P&L, minus fees. */
  balance: number;
  /** Commission per fill, in percent of the traded value. */
  feePct: number;
  positions: Record<string, PaperPosition>;
  orders: PaperOrder[];
  fills: PaperFill[];
}

export interface OrderRequest {
  symbol: string;
  side: Side;
  type: OrderType;
  qty: number;
  /** Limit / stop price. */
  price?: number;
  sl?: number;
  tp?: number;
}

export interface PaperEvent {
  kind: "fill" | "error";
  title: string;
  body: string;
}

export interface Result {
  account: PaperAccount;
  events: PaperEvent[];
  /** Set when the request was rejected; the account is then unchanged. */
  error?: string;
}

export const DEFAULT_BALANCE = 10_000;
/** Settlement currency of new accounts (and of accounts saved before the field existed). */
export const DEFAULT_CURRENCY = "USDT";
const MAX_FILLS = 500;
const EPS = 1e-12;

/**
 * Round practice amounts for accounts that settle in a crypto quote asset (ETHBTC, SOLETH...), so a
 * BTC account doesn't start with 10,000 BTC. Stablecoins and fiat get DEFAULT_BALANCE.
 */
const CRYPTO_QUOTE_BALANCE: Readonly<Record<string, number>> = { BTC: 1, ETH: 10, BNB: 50 };

/** The starting balance for an account in `currency`, scaled from `base` (in DEFAULT_BALANCE terms). */
export function defaultBalanceFor(currency: string, base = DEFAULT_BALANCE): number {
  const units = CRYPTO_QUOTE_BALANCE[currency.toUpperCase()];
  return units != null ? units * (base / DEFAULT_BALANCE) : base;
}

/** The currency a paper account must settle in to trade `symbol` (its quote), or the default. */
export const accountCurrencyFor = (symbol: string): string => (symbol && !isUnservedSymbol(symbol) && !isChartsOnly(symbol) && currencyOf(symbol)) || DEFAULT_CURRENCY;

export const newAccount = (balance = DEFAULT_BALANCE, feePct = 0.1, currency = DEFAULT_CURRENCY): PaperAccount => ({
  currency,
  startBalance: balance,
  balance,
  feePct,
  positions: {},
  orders: [],
  fills: [],
});

let seq = 0;
const nextId = (now: number) => `${now.toString(36)}${(seq++).toString(36)}`;

const signed = (side: Side, qty: number) => (side === "buy" ? qty : -qty);

export const unrealized = (p: PaperPosition, price: number) => p.qty * (price - p.avgPrice);

export interface Summary {
  equity: number;
  unrealized: number;
  realized: number;
  /** Notional of open positions at their entry price. */
  margin: number;
  /** What new exposure may still use. */
  available: number;
}

/** Account totals at the given last prices (a position with no known price counts at its entry). */
export function summarize(acc: PaperAccount, prices: Record<string, number>): Summary {
  let upnl = 0;
  let margin = 0;
  for (const p of Object.values(acc.positions)) {
    upnl += unrealized(p, prices[p.symbol] ?? p.avgPrice);
    margin += Math.abs(p.qty) * p.avgPrice;
  }
  const equity = acc.balance + upnl;
  return { equity, unrealized: upnl, realized: acc.balance - acc.startBalance, margin, available: Math.max(0, equity - margin) };
}

/** Extra notional a fill of `qty` would add: only the part that grows or flips the position counts. */
function addedExposure(acc: PaperAccount, symbol: string, side: Side, qty: number, price: number) {
  const cur = acc.positions[symbol]?.qty ?? 0;
  const delta = signed(side, qty);
  if (cur === 0 || Math.sign(cur) === Math.sign(delta)) return qty * price;
  return Math.max(0, qty - Math.abs(cur)) * price;
}

/** A bracket must sit on the losing (stop) / winning (target) side of the reference price. */
function bracketError(side: Side, ref: number, sl?: number, tp?: number) {
  const long = side === "buy";
  if (sl != null && (!(sl > 0) || (long ? sl >= ref : sl <= ref))) return `Stop loss must be ${long ? "below" : "above"} ${formatPrice(ref)}`;
  if (tp != null && (!(tp > 0) || (long ? tp <= ref : tp >= ref))) return `Take profit must be ${long ? "above" : "below"} ${formatPrice(ref)}`;
  return null;
}

/** Applies one execution to the account: fees, netting against the open position, realized P&L. */
export function applyFill(
  acc: PaperAccount,
  f: { symbol: string; side: Side; qty: number; price: number; reason: FillReason; time: number; sl?: number; tp?: number },
): { account: PaperAccount; fill: PaperFill } {
  const fee = (f.qty * f.price * acc.feePct) / 100;
  const pos = acc.positions[f.symbol];
  const cur = pos?.qty ?? 0;
  const delta = signed(f.side, f.qty);
  let pnl = 0;
  let next: PaperPosition | null;

  if (cur === 0 || Math.sign(cur) === Math.sign(delta)) {
    // Open or add: volume-weighted entry.
    const qty = cur + delta;
    const avgPrice = pos ? (Math.abs(cur) * pos.avgPrice + f.qty * f.price) / Math.abs(qty) : f.price;
    next = { symbol: f.symbol, qty, avgPrice, sl: f.sl ?? pos?.sl, tp: f.tp ?? pos?.tp, openedAt: pos?.openedAt ?? f.time };
  } else {
    // Reduce, close or flip.
    const closing = Math.min(f.qty, Math.abs(cur));
    pnl = closing * (f.price - pos!.avgPrice) * Math.sign(cur);
    const rest = cur + delta;
    if (Math.abs(rest) <= EPS * Math.max(1, Math.abs(cur))) next = null;
    else if (Math.sign(rest) === Math.sign(cur)) next = { ...pos!, qty: rest };
    else next = { symbol: f.symbol, qty: rest, avgPrice: f.price, sl: f.sl, tp: f.tp, openedAt: f.time };
  }

  const positions = { ...acc.positions };
  if (next) positions[f.symbol] = next;
  else delete positions[f.symbol];

  const fill: PaperFill = { id: nextId(f.time), symbol: f.symbol, side: f.side, qty: f.qty, price: f.price, fee, pnl, reason: f.reason, time: f.time };
  return {
    account: { ...acc, balance: acc.balance + pnl - fee, positions, fills: [fill, ...acc.fills].slice(0, MAX_FILLS) },
    fill,
  };
}

const REASON_LABEL: Record<FillReason, string> = {
  market: "Market order filled",
  limit: "Limit order filled",
  stop: "Stop order filled",
  sl: "Stop loss hit",
  tp: "Take profit hit",
  close: "Position closed",
};

/**
 * Why `symbol` cannot be traded at `now`, or null when it can: a market that is shut by its
 * trading calendar (night, weekend, holiday) cannot fill.
 */
export function marketClosedReason(symbol: string, now: number): string | null {
  const cal = calendarFor(symbol);
  if (isOpen(cal, now)) return null;
  const next = nextSession(cal, now);
  const when = next ? ` It opens ${next.date} at ${exchangeClock(next.open, cal.timezone)} (${cal.timezone}).` : "";
  return `${cal.name} is closed.${when}`;
}

function fillEvent(f: PaperFill, currency: string): PaperEvent {
  const base = baseOf(f.symbol);
  const pnl = f.pnl !== 0 ? ` · P&L ${formatSignedMoney(f.pnl - f.fee)} ${currency}` : "";
  return {
    kind: "fill",
    title: `${REASON_LABEL[f.reason]}: ${f.side === "buy" ? "Bought" : "Sold"} ${formatQty(f.qty)} ${base}`,
    body: `${f.symbol} at ${formatPrice(f.price)}${pnl}`,
  };
}

/**
 * Places an order at the current `last` price. Market orders fill at once; a
 * limit that is already marketable fills at once at the better price; a stop
 * must be on the far side of the market.
 */
export function placeOrder(acc: PaperAccount, req: OrderRequest, last: number | undefined, now: number): Result {
  const reject = (error: string): Result => ({ account: acc, events: [], error });
  if (isUnservedSymbol(req.symbol)) return reject(UNSERVED_NOTE);
  // Indian market data (Dhan) is licensed for charts only: no paper orders on it.
  if (isChartsOnly(req.symbol)) return reject(CHARTS_ONLY_NOTE);
  const priced = currencyOf(req.symbol);
  if (priced && priced !== acc.currency) return reject(`This paper account settles in ${acc.currency}; ${req.symbol} is priced in ${priced}`);
  if (!(req.qty > 0) || !Number.isFinite(req.qty)) return reject("Enter a quantity above 0");
  if (last == null || !(last > 0)) return reject("Waiting for a live price");
  const buy = req.side === "buy";

  if (req.type !== "market" && (!(req.price! > 0) || !Number.isFinite(req.price!))) return reject("Enter a price above 0");
  if (req.type === "stop" && (buy ? req.price! <= last : req.price! >= last)) {
    return reject(`A ${req.side} stop must be ${buy ? "above" : "below"} the current price (${formatPrice(last)})`);
  }

  const marketable = req.type === "market" || (req.type === "limit" && (buy ? req.price! >= last : req.price! <= last));
  // A shut market cannot fill: market orders (and limits that would fill now) wait for the open.
  const closed = marketable ? marketClosedReason(req.symbol, now) : null;
  if (closed) return reject(req.type === "market" ? `${closed} Place a limit or stop order to work at the open.` : closed);
  const execPrice = req.type === "market" ? last : marketable ? (buy ? Math.min(req.price!, last) : Math.max(req.price!, last)) : req.price!;
  const ref = marketable ? execPrice : req.price!;
  const bErr = bracketError(req.side, ref, req.sl, req.tp);
  if (bErr) return reject(bErr);

  const need = addedExposure(acc, req.symbol, req.side, req.qty, ref);
  const { available } = summarize(acc, { [req.symbol]: last });
  if (need > available + 1e-9) return reject(`Not enough margin: needs ${formatPrice(need)} ${acc.currency}, ${formatPrice(available)} available`);

  if (marketable) {
    const { account, fill } = applyFill(acc, {
      symbol: req.symbol,
      side: req.side,
      qty: req.qty,
      price: execPrice,
      reason: req.type === "market" ? "market" : "limit",
      time: now,
      sl: req.sl,
      tp: req.tp,
    });
    return { account, events: [fillEvent(fill, acc.currency)] };
  }

  const order: PaperOrder = { id: nextId(now), symbol: req.symbol, side: req.side, type: req.type as "limit" | "stop", qty: req.qty, price: req.price!, sl: req.sl, tp: req.tp, createdAt: now };
  return { account: { ...acc, orders: [...acc.orders, order] }, events: [] };
}

/**
 * Runs a new last price for `symbol` through its working orders and its
 * position's stop-loss / take-profit. Limits fill at their price (or better),
 * stops and stop-losses at the market, take-profits at their level. Nothing
 * fills while the market is shut by its trading calendar (a stray print after
 * the close, or a delayed feed catching up, never fills an order).
 */
export function onPrice(acc: PaperAccount, symbol: string, last: number, now: number): Result {
  let account = acc;
  const events: PaperEvent[] = [];
  if (!isOpen(calendarFor(symbol), now)) return { account, events };

  for (const o of acc.orders) {
    if (o.symbol !== symbol) continue;
    const buy = o.side === "buy";
    const hit = o.type === "limit" ? (buy ? last <= o.price : last >= o.price) : buy ? last >= o.price : last <= o.price;
    if (!hit) continue;
    account = { ...account, orders: account.orders.filter((x) => x.id !== o.id) };
    const price = o.type === "limit" ? (buy ? Math.min(o.price, last) : Math.max(o.price, last)) : last;
    if (addedExposure(account, symbol, o.side, o.qty, price) > summarize(account, { [symbol]: last }).available + 1e-9) {
      events.push({ kind: "error", title: `${symbol} order cancelled`, body: `Not enough margin to ${o.side} ${formatQty(o.qty)} at ${formatPrice(price)}` });
      continue;
    }
    const r = applyFill(account, { symbol, side: o.side, qty: o.qty, price, reason: o.type, time: now, sl: o.sl, tp: o.tp });
    account = r.account;
    events.push(fillEvent(r.fill, acc.currency));
  }

  const pos = account.positions[symbol];
  if (pos) {
    const long = pos.qty > 0;
    const side: Side = long ? "sell" : "buy";
    const slHit = pos.sl != null && (long ? last <= pos.sl : last >= pos.sl);
    const tpHit = pos.tp != null && (long ? last >= pos.tp : last <= pos.tp);
    if (slHit || tpHit) {
      // A target fills at its level (or better); a stop at the market, which may have gapped past it.
      const price = slHit ? last : long ? Math.max(pos.tp!, last) : Math.min(pos.tp!, last);
      const r = applyFill(account, { symbol, side, qty: Math.abs(pos.qty), price, reason: slHit ? "sl" : "tp", time: now });
      account = r.account;
      events.push(fillEvent(r.fill, acc.currency));
    }
  }
  return { account, events };
}

export function closePosition(acc: PaperAccount, symbol: string, last: number | undefined, now: number): Result {
  const pos = acc.positions[symbol];
  if (!pos) return { account: acc, events: [] };
  if (last == null) return { account: acc, events: [], error: "Waiting for a live price" };
  const closed = marketClosedReason(symbol, now);
  if (closed) return { account: acc, events: [], error: `${closed} The position can be closed once it opens.` };
  const { account, fill } = applyFill(acc, { symbol, side: pos.qty > 0 ? "sell" : "buy", qty: Math.abs(pos.qty), price: last, reason: "close", time: now });
  return { account, events: [fillEvent(fill, acc.currency)] };
}

export const cancelOrder = (acc: PaperAccount, id: string): PaperAccount => ({ ...acc, orders: acc.orders.filter((o) => o.id !== id) });

export function moveOrder(acc: PaperAccount, id: string, price: number): PaperAccount {
  if (!(price > 0)) return acc;
  return { ...acc, orders: acc.orders.map((o) => (o.id === id ? { ...o, price } : o)) };
}

/** Sets (number) or removes (null) a position's stop-loss / take-profit; `undefined` leaves it as is. */
export function setBracket(acc: PaperAccount, symbol: string, b: { sl?: number | null; tp?: number | null }): PaperAccount {
  const pos = acc.positions[symbol];
  if (!pos) return acc;
  const next = { ...pos };
  if (b.sl !== undefined) next.sl = b.sl ?? undefined;
  if (b.tp !== undefined) next.tp = b.tp ?? undefined;
  return { ...acc, positions: { ...acc.positions, [symbol]: next } };
}

/** Accepts only well-formed saved state, so a corrupted localStorage entry can't break the page. */
export function restoreAccount(raw: unknown): PaperAccount {
  const a = raw as Partial<PaperAccount> | null;
  if (!a || typeof a.balance !== "number" || typeof a.startBalance !== "number") return newAccount();
  return {
    // Accounts saved before the field existed were USDT accounts.
    currency: typeof a.currency === "string" && a.currency ? a.currency : DEFAULT_CURRENCY,
    startBalance: a.startBalance,

    balance: a.balance,
    feePct: typeof a.feePct === "number" ? a.feePct : 0.1,
    positions: a.positions && typeof a.positions === "object" ? a.positions : {},
    orders: Array.isArray(a.orders) ? a.orders : [],
    fills: Array.isArray(a.fills) ? a.fills : [],
  };
}

export const LINE_COLORS = { position: "#3b9eff", sl: "#ef4444", tp: "#22c55e", buy: "#14b8a6", sell: "#f97316" };

/** Chart lines for one symbol: its position (with live P&L), bracket levels and working orders. */
export function chartLines(acc: PaperAccount, symbol: string, last: number | undefined): OrderLine[] {
  const lines: OrderLine[] = [];
  const pos = acc.positions[symbol];
  if (pos) {
    const long = pos.qty > 0;
    const pnl = unrealized(pos, last ?? pos.avgPrice);
    lines.push({
      id: `pos:${symbol}`,
      price: pos.avgPrice,
      color: LINE_COLORS.position,
      label: `${long ? "Long" : "Short"} ${formatQty(Math.abs(pos.qty))} · ${formatSignedMoney(pnl)}`,
      draggable: false,
      cancellable: true,
      dashed: false,
    });
    if (pos.sl != null) {
      lines.push({ id: `sl:${symbol}`, price: pos.sl, color: LINE_COLORS.sl, label: `SL ${formatSignedMoney(pos.qty * (pos.sl - pos.avgPrice))}`, draggable: true, cancellable: true, dashed: true });
    }
    if (pos.tp != null) {
      lines.push({ id: `tp:${symbol}`, price: pos.tp, color: LINE_COLORS.tp, label: `TP ${formatSignedMoney(pos.qty * (pos.tp - pos.avgPrice))}`, draggable: true, cancellable: true, dashed: true });
    }
  }
  for (const o of acc.orders) {
    if (o.symbol !== symbol) continue;
    lines.push({
      id: `ord:${o.id}`,
      price: o.price,
      color: o.side === "buy" ? LINE_COLORS.buy : LINE_COLORS.sell,
      label: `${o.side === "buy" ? "Buy" : "Sell"} ${o.type} ${formatQty(o.qty)}`,
      draggable: true,
      cancellable: true,
      dashed: true,
    });
  }
  return lines;
}
