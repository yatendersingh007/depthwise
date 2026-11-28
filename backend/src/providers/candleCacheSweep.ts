import type { DatabaseSync } from "node:sqlite";
import { CANDLE_CACHE_MAX_ROWS } from "../config.js";
import { candleStoreOf } from "./candleCache.js";

/**
 * The row cap of the persistent candle cache (security validation C, lead 11). `candles` only ever
 * grew, and an anonymous caller can fill it at the rate of their rate limit, so the cache is held to
 * CANDLE_CACHE_MAX_ROWS bars by a background sweep. It evicts whole keys (venue and market, symbol,
 * interval), the least recently read first, each together with its covered ranges, so what remains is
 * always consistent and a later read of an evicted key simply refetches. Nothing on the request path
 * counts or evicts: reads only note, throttled, that a key was read (candleCache.ts `touch`).
 */

export interface SweepOptions {
  /** Bars deleted per transaction, and between yields to the event loop (default 20,000). */
  chunkRows?: number;
  /** Checked between keys; the sweep ends early once true. */
  shouldStop?: () => boolean;
}

export interface SweepResult {
  rowsEvicted: number;
  keysEvicted: number;
}

const KEYS_PER_BATCH = 500;
const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Evicts least recently read keys until at most `maxRows` bars remain. */
export async function sweepCandleCache(db: DatabaseSync, maxRows: number, { chunkRows = 20_000, shouldStop }: SweepOptions = {}): Promise<SweepResult> {
  const store = candleStoreOf(db);
  const out: SweepResult = { rowsEvicted: 0, keysEvicted: 0 };
  let total = store.totalBars();
  let sinceYield = 0;
  while (total > maxRows) {
    const batch = store.oldestKeys(KEYS_PER_BATCH);
    if (batch.length === 0) break;
    for (const { key } of batch) {
      if (total <= maxRows || shouldStop?.()) return out;
      const removed = await store.evict(key, chunkRows, yieldToLoop);
      total -= removed;
      out.rowsEvicted += removed;
      out.keysEvicted += 1;
      // Many small keys must not hold the loop either.
      sinceYield += removed + 1;
      if (sinceYield >= chunkRows) {
        sinceYield = 0;
        await yieldToLoop();
      }
    }
  }
  return out;
}

export interface CandleCacheSweepOptions {
  maxRows?: number;
  /** Gap between sweeps (default 10 minutes). */
  intervalMs?: number;
}

/**
 * Sweeps once at start and then every `intervalMs`, on an unref'd timer (it never keeps the process
 * alive). A sweep still running when the next tick comes is not doubled. Returns a function that stops it.
 */
export function startCandleCacheSweep(db: DatabaseSync, { maxRows = CANDLE_CACHE_MAX_ROWS, intervalMs = 10 * 60_000 }: CandleCacheSweepOptions = {}): () => void {
  let stopped = false;
  let running = false;
  const run = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const { rowsEvicted, keysEvicted } = await sweepCandleCache(db, maxRows, { shouldStop: () => stopped });
      if (keysEvicted > 0) console.log(`[candles] over the ${maxRows} bar cap: evicted ${rowsEvicted} bars of ${keysEvicted} least recently read keys`);
    } catch (err) {
      console.error(`[candles] cache sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
