import { zoneLabel } from "./calendarFormat";

/**
 * Decimal places of a price step: 0.01 -> 2, 0.5 -> 1, 5 -> 0, 1e-8 -> 8, 0.25 -> 2, 0.025 -> 3.
 * Counted from the step's decimal digits, not its order of magnitude, so steps that aren't powers
 * of ten keep every digit they need (capped at 12).
 */
export function decimalsOf(step: number): number {
  if (!(step > 0) || !Number.isFinite(step)) return 0;
  const frac = (step.toFixed(12).split(".")[1] ?? "").replace(/0+$/, "");
  // Smaller than 12 places can show: as many as there are.
  if (frac === "" && step < 1) return 12;
  return frac.length;
}

/**
 * Decimal places for a price. With the instrument's tick size (Binance PRICE_FILTER, NSE 0.05...)
 * the decimals of that step; without one, what suits the price's magnitude, so small coins like
 * DOGE keep their detail.
 */
export function precisionFor(price: number, tickSize?: number | null) {
  if (tickSize != null && tickSize > 0) return decimalsOf(tickSize);
  const p = Math.abs(price);
  if (p >= 1000) return 2;
  if (p >= 10) return 3;
  if (p >= 1) return 4;
  if (p >= 0.01) return 5;
  return 8;
}

export function formatPrice(n: number, tickSize?: number | null) {
  const p = precisionFor(n, tickSize);
  return n.toLocaleString("en-US", { minimumFractionDigits: p, maximumFractionDigits: p });
}

export function formatMoney(n: number) {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatPct(n: number, signed = true) {
  if (!Number.isFinite(n)) return "--";
  return `${signed && n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

export function compact(n: number) {
  return Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(n);
}

const timeFormats = new Map<string, Intl.DateTimeFormat>();
const timeFormatIn = (timeZone: string) => {
  let f = timeFormats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });
    timeFormats.set(timeZone, f);
  }
  return f;
};

/**
 * A bar or trade time (unix seconds) in the zone of the chart's time axis (UTC for crypto, the
 * exchange's zone for others), labelled so it is never read as local time: "15 Jun 25, 00:13 UTC",
 * "23 Nov 26, 09:15 IST".
 */
export function formatTime(sec: number, timeZone = "UTC") {
  return `${timeFormatIn(timeZone).format(sec * 1000)} ${zoneLabel(timeZone, sec * 1000)}`;
}

/** Base-asset quantity: more decimals for small amounts, trailing zeros dropped. */
export function formatQty(n: number) {
  const a = Math.abs(n);
  const digits = a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.001 ? 6 : 8;
  return n.toLocaleString("en-US", { maximumFractionDigits: digits });
}

/**
 * The paper ticket's submit label: "Buy 0.01 BTC at market", "Sell 2 ETH at limit 3,120.50". The price
 * reads like every other price in the app (grouped digits); a price not typed yet is "--".
 */
export function orderButtonText(side: "buy" | "sell", qty: number, base: string, type: "market" | "limit" | "stop", price: number): string {
  const what = type === "market" ? "at market" : `at ${type} ${Number.isFinite(price) && price > 0 ? formatPrice(price) : "--"}`;
  return [side === "buy" ? "Buy" : "Sell", Number.isFinite(qty) && qty > 0 ? formatQty(qty) : "", base, what].filter(Boolean).join(" ");
}

/** Money with an explicit sign, e.g. "+12.30" / "−4.10". */
export function formatSignedMoney(n: number) {
  const s = formatMoney(Math.abs(n));
  return n > 0 ? `+${s}` : n < 0 ? `−${s}` : s;
}

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/** Short date and time in the viewer's locale, e.g. "21 Nov, 14:05" or "Nov 21, 2:05 PM". */
export const formatDateTime = (ms: number) => dateTimeFormat.format(ms);

/** "14:05:09": wall-clock time at `ms` in `timeZone` (24-hour), the browser's own zone when none is given. */
export function formatClock(ms: number, timeZone?: string) {
  return new Date(ms).toLocaleTimeString("en-GB", { hourCycle: "h23", ...(timeZone ? { timeZone } : {}) });
}
