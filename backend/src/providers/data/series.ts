/** One reference value with its previous observation (FX rates, yields, spot prices). */
export interface SeriesValue {
  id: string;
  label: string;
  /** e.g. "%", "USD/bbl", "" for a plain rate. */
  unit: string;
  value: number | null;
  prev: number | null;
  /** value − prev. */
  change: number | null;
  /** Percent change from prev. */
  changePct: number | null;
  /** Observation date, YYYY-MM-DD. */
  date: string | null;
}

export function seriesValue(id: string, label: string, unit: string, value: number | null, prev: number | null, date: string | null): SeriesValue {
  const change = value != null && prev != null ? value - prev : null;
  const changePct = change != null && prev ? (change / Math.abs(prev)) * 100 : null;
  return { id, label, unit, value, prev, change, changePct, date };
}

/** YYYY-MM-DD → ms at 00:00 UTC (NaN-safe: undefined when unparsable). */
export function dateMs(date: string | null | undefined): number | undefined {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return undefined;
  const t = Date.parse(`${date.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(t) ? t : undefined;
}

/** YYYY-MM-DD of a ms time (UTC). */
export const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The newest date among values (YYYY-MM-DD sorts as text). */
export function newestDate(values: readonly { date: string | null }[]): string | null {
  return values.reduce<string | null>((a, v) => (v.date && (!a || v.date > a) ? v.date : a), null);
}
