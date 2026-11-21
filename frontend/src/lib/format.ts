/** Decimal places that suit a price's magnitude, so small coins like DOGE keep their detail. */
export function precisionFor(price: number) {
  const p = Math.abs(price);
  if (p >= 1000) return 2;
  if (p >= 10) return 3;
  if (p >= 1) return 4;
  if (p >= 0.01) return 5;
  return 8;
}

export function formatPrice(n: number) {
  const p = precisionFor(n);
  return n.toLocaleString("en-US", { minimumFractionDigits: p, maximumFractionDigits: p });
}

export function formatMoney(n: number) {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatPct(n: number, signed = true) {
  if (!Number.isFinite(n)) return "—";
  return `${signed && n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

export function compact(n: number) {
  return Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(n);
}

const utcTimeFormat = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

/**
 * A bar or trade time (unix seconds) in UTC, the zone of the chart's time axis, labelled so it is
 * never read as local time: "15 Jun 25, 00:13 UTC".
 */
export function formatTime(sec: number) {
  return `${utcTimeFormat.format(sec * 1000)} UTC`;
}

/** Base-asset quantity: more decimals for small amounts, trailing zeros dropped. */
export function formatQty(n: number) {
  const a = Math.abs(n);
  const digits = a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.001 ? 6 : 8;
  return n.toLocaleString("en-US", { maximumFractionDigits: digits });
}

/** Money with an explicit sign, e.g. "+12.30" / "−4.10". */
export function formatSignedMoney(n: number) {
  const s = formatMoney(Math.abs(n));
  return n > 0 ? `+${s}` : n < 0 ? `−${s}` : s;
}

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/** Short date and time in the viewer's locale, e.g. "21 Nov, 14:05" or "Nov 21, 2:05 PM". */
export const formatDateTime = (ms: number) => dateTimeFormat.format(ms);

export function formatClock(ms: number) {
  return new Date(ms).toLocaleTimeString("en-GB", { hour12: false });
}
