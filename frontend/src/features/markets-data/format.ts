import { feedBadge, type FeedBadge, type FeedMeta } from "@/lib/markets";

/** Formatting for the data panels. Pure, so it is unit-tested. */

/** "$3.21T", "$842.5B", "$12.3M", "$950K", "$12.34". */
export function compactUsd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "n/a";
  const sign = v < 0 ? "-" : "";
  const a = Math.abs(v);
  const units: [number, string][] = [
    [1e12, "T"],
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [n, s] of units) if (a >= n) return `${sign}$${(a / n).toFixed(a / n >= 100 ? 0 : a / n >= 10 ? 1 : 2)}${s}`;
  return `${sign}$${a.toFixed(2)}`;
}

/** "+1.25%" / "-0.80%"; n/a for null. */
export function signedPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "n/a";
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}%`;
}

/** A funding fraction as a percent: 0.0001 → "+0.0100%". */
export const fundingText = (rate: number | null | undefined) => (rate == null ? "n/a" : signedPct(rate * 100, 4));

/** Up/down/flat for colouring a change (price direction only). */
export const direction = (v: number | null | undefined): "up" | "down" | "" => (v == null || v === 0 ? "" : v > 0 ? "up" : "down");

/** A rate or price with sensible digits: FX majors 4 dp, JPY/INR-sized 2 dp, yields 2 dp. */
export function refValue(v: number | null | undefined, unit = ""): string {
  if (v == null || !Number.isFinite(v)) return "n/a";
  if (unit === "%") return `${v.toFixed(2)}%`;
  const digits = Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 20 ? 2 : 4;
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** A change in percentage points for yields ("+0.05 pp"), else a signed percent. */
export function changeText(change: number | null, changePct: number | null, unit: string): string {
  if (unit === "%") return change == null ? "n/a" : `${change > 0 ? "+" : change < 0 ? "−" : ""}${Math.abs(change).toFixed(2)} pp`;
  return signedPct(changePct);
}

/** The newest year among cells ("2024"), or null. */
export const newestYear = (years: readonly (string | null)[]): string | null => years.reduce<string | null>((a, y) => (y && (!a || y > a) ? y : a), null);

/**
 * An annual percentage cell: "6.5%", with its year appended when it is older than the column's
 * newest year ("0.4% ’23"), so a lagging economy is never read as this year's figure.
 */
export function annualCell(value: number | null, year: string | null, columnYear: string | null): string {
  if (value == null || !Number.isFinite(value)) return "n/a";
  const text = `${value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}%`;
  return year && columnYear && year !== columnYear ? `${text} ’${year.slice(2)}` : text;
}

/**
 * The band a Fear & Greed reading falls in, in our words, and a tone token. Sentiment is not price
 * direction, so it uses the warn/info tones, never up/down.
 */
export function sentimentBand(value: number): { label: string; tone: "warn" | "info" | "neutral" } {
  if (value <= 24) return { label: "Extreme fear", tone: "warn" };
  if (value <= 44) return { label: "Fear", tone: "warn" };
  if (value <= 55) return { label: "Neutral", tone: "neutral" };
  if (value <= 75) return { label: "Greed", tone: "info" };
  return { label: "Extreme greed", tone: "info" };
}

/** "just now", "45s ago", "12m ago", "3h ago", "2d ago". */
export function ago(ms: number, now: number): string {
  const d = Math.max(0, now - ms);
  if (d < 10_000) return "just now";
  if (d < 90_000) return `${Math.round(d / 1000)}s ago`;
  if (d < 90 * 60_000) return `${Math.round(d / 60_000)}m ago`;
  if (d < 36 * 3600_000) return `${Math.round(d / 3600_000)}h ago`;
  return `${Math.round(d / 86_400_000)}d ago`;
}

/** "21 Nov 2026" for a YYYY-MM-DD or ms date. */
export function dayLabel(date: string | number | null | undefined): string {
  if (date == null) return "n/a";
  const ms = typeof date === "number" ? date : Date.parse(`${date.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return "n/a";
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export interface Freshness {
  badge: FeedBadge;
  /** "Updated 3m ago" / "Showing data from 14:05 UTC, retrying". */
  line: string;
  /** The source failed: shown with the warn tone. */
  stale: boolean;
}

/**
 * Badge and caption for an envelope: the source's own freshness (LIVE / DELAYED / EOD / DAILY REF)
 * plus when we last fetched it; a stale answer says so (UX note: keep the last good data with a
 * "showing data from HH:MM, retrying" notice).
 */
export function freshness(env: FeedMeta & { fetchedAt: number; stale: boolean }, now: number): Freshness {
  const badge = feedBadge(env, now);
  if (env.stale) {
    const t = new Date(env.fetchedAt);
    const hhmm = `${String(t.getUTCHours()).padStart(2, "0")}:${String(t.getUTCMinutes()).padStart(2, "0")} UTC`;
    return { badge, line: `Source unavailable. Showing data from ${hhmm}, retrying`, stale: true };
  }
  if (env.feed === "annual") return { badge, line: `Annual data, latest year ${new Date(env.asOf).getUTCFullYear()} · checked ${ago(env.fetchedAt, now)}`, stale: false };
  const daily = env.feed === "daily_ref" || env.feed === "eod";
  return { badge, line: daily ? `As of ${dayLabel(env.asOf)} · checked ${ago(env.fetchedAt, now)}` : `Updated ${ago(env.fetchedAt, now)}`, stale: false };
}

/** Delay before the next poll: doubles per consecutive failure, capped at 8× the interval. */
export const nextDelay = (everyMs: number, failures: number) => everyMs * Math.min(8, 2 ** Math.max(0, failures));

/** "≈ 3.2 B shares", "$400.1B", "$7.10" for SEC metrics. */
export function metricValue(v: number | null | undefined, unit: "USD" | "USD/share" | "shares"): string {
  if (v == null) return "n/a";
  if (unit === "USD/share") return `${v < 0 ? "−" : ""}$${Math.abs(v).toFixed(2)}`;
  if (unit === "shares") return `${(v / 1e9 >= 1 ? (v / 1e9).toFixed(2) + "B" : (v / 1e6).toFixed(1) + "M")} shares`;
  return compactUsd(v);
}

/** "FY2025", "Q1 FY2026" from a fact's fiscal fields. */
export function periodLabel(fiscalYear: number | null, fiscalPeriod: string | null): string {
  if (!fiscalYear) return "";
  return fiscalPeriod && fiscalPeriod !== "FY" ? `${fiscalPeriod} FY${fiscalYear}` : `FY${fiscalYear}`;
}
