import type { Candle } from "../types";
import { nulls, type Series } from "./core";

export type PivotKind = "classic" | "fibonacci" | "camarilla";
export type PivotPeriod = "auto" | "day" | "week" | "month" | "year";

export interface PivotLevels {
  p: number;
  r1: number;
  r2: number;
  r3: number;
  s1: number;
  s2: number;
  s3: number;
}

/** Pivot levels for the next period from the previous period's high, low and close. */
export function pivotLevels(kind: PivotKind, high: number, low: number, close: number): PivotLevels {
  const p = (high + low + close) / 3;
  const range = high - low;
  if (kind === "fibonacci") {
    return { p, r1: p + 0.382 * range, r2: p + 0.618 * range, r3: p + range, s1: p - 0.382 * range, s2: p - 0.618 * range, s3: p - range };
  }
  if (kind === "camarilla") {
    const k = 1.1 * range;
    return { p, r1: close + k / 12, r2: close + k / 6, r3: close + k / 4, s1: close - k / 12, s2: close - k / 6, s3: close - k / 4 };
  }
  return { p, r1: 2 * p - low, r2: p + range, r3: high + 2 * (p - low), s1: 2 * p - high, s2: p - range, s3: low - 2 * (high - p) };
}

/** The pivot period for a bar size when the setting is "auto". */
export function autoPivotPeriod(barSeconds: number): Exclude<PivotPeriod, "auto"> {
  if (barSeconds <= 1800) return "day";
  if (barSeconds <= 43200) return "week";
  if (barSeconds <= 259200) return "month";
  return "year";
}

/** Index of the UTC calendar period a timestamp (unix seconds) falls in. */
export function periodIndex(time: number, period: Exclude<PivotPeriod, "auto">): number {
  const day = Math.floor(time / 86400);
  if (period === "day") return day;
  // 1970-01-01 was a Thursday; +3 makes weeks start on Monday.
  if (period === "week") return Math.floor((day + 3) / 7);
  const d = new Date(time * 1000);
  return period === "month" ? d.getUTCFullYear() * 12 + d.getUTCMonth() : d.getUTCFullYear();
}

export type PivotSeries = Record<keyof PivotLevels, Series>;

/**
 * Pivot points per calendar period, from the previous period's HLC. The first
 * bar of each period is left empty so each period draws as its own segment.
 */
export function pivotPoints(candles: readonly Candle[], kind: PivotKind, period: Exclude<PivotPeriod, "auto">): PivotSeries {
  const n = candles.length;
  const out: PivotSeries = { p: nulls(n), r1: nulls(n), r2: nulls(n), r3: nulls(n), s1: nulls(n), s2: nulls(n), s3: nulls(n) };
  let current = -Infinity;
  let hi = -Infinity;
  let lo = Infinity;
  let close = 0;
  let levels: PivotLevels | null = null;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const idx = periodIndex(c.time, period);
    if (idx !== current) {
      levels = Number.isFinite(current) ? pivotLevels(kind, hi, lo, close) : null;
      current = idx;
      hi = c.high;
      lo = c.low;
      close = c.close;
      continue;
    }
    hi = Math.max(hi, c.high);
    lo = Math.min(lo, c.low);
    close = c.close;
    if (levels) for (const k of Object.keys(out) as (keyof PivotLevels)[]) out[k][i] = levels[k];
  }
  return out;
}

export interface VolumeProfile {
  /** Price of the bottom of row 0. */
  low: number;
  /** Height of one row in price. */
  step: number;
  /** Volume per row, bottom to top, split by bar direction. */
  rows: { up: number; down: number }[];
  /** Row with the most volume (point of control). */
  poc: number;
  /** Value area: the rows around the POC holding `valueArea` of the volume (inclusive row indices). */
  vah: number;
  val: number;
  total: number;
}

/**
 * Volume-by-price histogram. Each bar's volume is spread evenly over the rows
 * its high-low range overlaps (a bar with no range goes into one row).
 */
export function volumeProfile(candles: readonly Candle[], rowCount = 24, valueArea = 0.7): VolumeProfile | null {
  if (candles.length === 0 || rowCount < 1) return null;
  let low = Infinity;
  let high = -Infinity;
  for (const c of candles) {
    low = Math.min(low, c.low);
    high = Math.max(high, c.high);
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  const step = high > low ? (high - low) / rowCount : Math.max(Math.abs(high) * 1e-4, 1e-8);
  const rows = Array.from({ length: rowCount }, () => ({ up: 0, down: 0 }));
  const rowOf = (price: number) => Math.min(rowCount - 1, Math.max(0, Math.floor((price - low) / step)));
  let total = 0;
  for (const c of candles) {
    if (c.volume <= 0) continue;
    total += c.volume;
    const side = c.close >= c.open ? "up" : "down";
    const range = c.high - c.low;
    if (range <= 0) {
      rows[rowOf(c.close)][side] += c.volume;
      continue;
    }
    for (let r = rowOf(c.low); r <= rowOf(c.high); r++) {
      const overlap = Math.min(c.high, low + (r + 1) * step) - Math.max(c.low, low + r * step);
      if (overlap > 0) rows[r][side] += (c.volume * overlap) / range;
    }
  }
  const vol = rows.map((r) => r.up + r.down);
  let poc = 0;
  vol.forEach((v, i) => v > vol[poc] && (poc = i));
  // Grow the value area from the POC towards the larger neighbouring row.
  let val = poc;
  let vah = poc;
  let inArea = vol[poc];
  while (inArea < total * valueArea && (val > 0 || vah < rowCount - 1)) {
    const below = val > 0 ? vol[val - 1] : -1;
    const above = vah < rowCount - 1 ? vol[vah + 1] : -1;
    if (above >= below) inArea += vol[++vah];
    else inArea += vol[--val];
  }
  return { low, step, rows, poc, vah, val, total };
}
