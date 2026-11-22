import { apiRequest, fetchKlines } from "@/lib/api";
import type { FundingRate } from "@/lib/strategy/engine";
import { klineWindows } from "@/lib/strategy/range";
import { INTERVAL_SECONDS, type Candle, type Interval } from "@/lib/types";

/** Candle and funding loaders for date-range backtests, intrabar precision and perpetual funding. */

const CHUNK = 5000;
const PARALLEL = 4;

/**
 * Every candle opening in [start, end] (unix seconds), oldest first, loaded in forward pages of
 * 5000 a few at a time. `onProgress` gets (bars loaded, bars expected).
 */
export async function fetchRange(
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
  signal?: AbortSignal,
  onProgress?: (loaded: number, total: number) => void,
): Promise<Candle[]> {
  const step = INTERVAL_SECONDS[interval];
  const windows = klineWindows(start, end, step, CHUNK);
  const total = Math.ceil((end - start + 1) / step);
  const chunks: Candle[][] = [];
  let loaded = 0;
  let next = 0;
  onProgress?.(0, total);
  const worker = async () => {
    while (next < windows.length) {
      const w = windows[next++];
      const part = await fetchKlines(symbol, interval, { startTime: w.start, endTime: w.end, limit: CHUNK, signal });
      chunks.push(part);
      loaded += part.length;
      onProgress?.(Math.min(loaded, total), total);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, windows.length) }, worker));
  const byTime = new Map<number, Candle>();
  for (const c of chunks.flat()) if (c.time >= start && c.time <= end) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

const FUNDING_PAGE = 1000;
const MAX_FUNDING_PAGES = 30;

/**
 * Settled funding rates of a perpetual between `start` and `end` (unix seconds), as percent. Throws
 * when the derivatives feed can't be reached (no perpetual for the symbol, plan, network); the
 * caller then falls back to the estimate.
 */
export async function fetchFundingRates(symbol: string, start: number, end: number, signal?: AbortSignal): Promise<FundingRate[]> {
  const out: FundingRate[] = [];
  let from = start * 1000;
  for (let page = 0; page < MAX_FUNDING_PAGES; page++) {
    const rows = await apiRequest<{ time: number; rate: number }[]>(
      `/api/markets/derivs/funding?symbol=${encodeURIComponent(symbol)}&startTime=${Math.floor(from)}&endTime=${Math.floor(end * 1000)}&limit=${FUNDING_PAGE}`,
      { signal },
    );
    if (!Array.isArray(rows)) throw new Error("Unexpected funding response");
    for (const r of rows) if (Number.isFinite(r.time) && Number.isFinite(r.rate)) out.push({ time: Math.floor(r.time / 1000), ratePct: r.rate * 100 });
    if (rows.length < FUNDING_PAGE) break;
    from = rows[rows.length - 1].time + 1;
  }
  const seen = new Set<number>();
  return out.filter((r) => !seen.has(r.time) && seen.add(r.time)).sort((a, b) => a.time - b.time);
}
