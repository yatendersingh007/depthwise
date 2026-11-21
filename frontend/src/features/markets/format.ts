/** Funding rate (a fraction) as a signed percent, e.g. +0.0100%. */
export function fundingPct(rate: number, digits = 4) {
  const pct = rate * 100;
  return `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct).toFixed(digits)}%`;
}

/** Annualized funding for a payment every `intervalHours`. */
export const annualized = (rate: number, intervalHours: number) => rate * (24 / intervalHours) * 365;

/** hh:mm:ss until `targetMs` (never negative). */
export function countdown(targetMs: number, nowMs: number) {
  const s = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** $1.23B style amount. */
export function usd(n: number) {
  return `$${Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: n >= 1e9 ? 2 : 1 }).format(n)}`;
}

/** Signed percent from a fraction, e.g. 0.0123 → +1.23%. */
export function signedPct(fraction: number, digits = 2) {
  const pct = fraction * 100;
  return `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct).toFixed(digits)}%`;
}

/** "12s", "4m", "2h" ago. */
export function ago(ms: number, now: number) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

/** The mark stream counts as live while its last message is younger than this. */
export const MARK_LIVE_MS = 30_000;

export type DerivsFreshness = { kind: "live"; asOf: number } | { kind: "snapshot"; asOf: number } | null;

/**
 * Freshness of the derivatives panel: live while the mark stream keeps updating, otherwise a
 * snapshot stamped with when the polled summary was produced.
 */
export function derivsFreshness(summaryAsOf: number | null | undefined, markAt: number | null | undefined, now: number): DerivsFreshness {
  if (markAt != null && now - markAt < MARK_LIVE_MS) return { kind: "live", asOf: markAt };
  if (summaryAsOf != null) return { kind: "snapshot", asOf: summaryAsOf };
  return null;
}
