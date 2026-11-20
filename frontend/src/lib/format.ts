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

export function formatTime(sec: number) {
  return new Date(sec * 1000).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
