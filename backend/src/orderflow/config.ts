const env = process.env;

const num = (v: string | undefined, def: number, min: number, max: number) => {
  if (v == null || v.trim() === "") return def;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def;
};

const DEPTH_LIMITS = [100, 500, 1000, 5000];

/** Order-flow settings (ORDERFLOW_* env vars). Memory per symbol is bounded by the retention and row caps. */
export const ORDERFLOW = {
  /** Depth heatmap column width. */
  heatmapBucketMs: num(env.ORDERFLOW_HEATMAP_BUCKET_MS, 5000, 1000, 60_000),
  /** How long heatmap columns are kept. */
  heatmapRetentionMs: num(env.ORDERFLOW_HEATMAP_RETENTION_MIN, 240, 5, 24 * 60) * 60_000,
  /** Heatmap price bucket, in basis points of the price when the symbol is first tracked. */
  heatmapStepBps: num(env.ORDERFLOW_HEATMAP_STEP_BPS, 1, 0.1, 100),
  /** Max price rows per heatmap column (the ones closest to the mid price are kept). */
  heatmapMaxRows: num(env.ORDERFLOW_HEATMAP_MAX_ROWS, 400, 20, 2000),
  /** A wide REST book snapshot (beyond the streamed top 20 levels) is taken this often. */
  heatmapSnapshotMs: num(env.ORDERFLOW_HEATMAP_SNAPSHOT_MS, 15_000, 5000, 300_000),
  /** Levels per side in the wide snapshot (Binance allows 100, 500, 1000 or 5000). */
  heatmapDepthLimit: DEPTH_LIMITS.find((n) => n >= num(env.ORDERFLOW_HEATMAP_DEPTH_LIMIT, 1000, 100, 5000)) ?? 1000,
  /** How long 1-minute footprint bars are kept. */
  footprintRetentionMs: num(env.ORDERFLOW_FOOTPRINT_RETENTION_MIN, 720, 10, 7 * 24 * 60) * 60_000,
  /** Footprint price level, in basis points of the first traded price. */
  footprintTickBps: num(env.ORDERFLOW_FOOTPRINT_TICK_BPS, 0.5, 0.05, 50),
  /** Pages of 1000 aggregate trades fetched to backfill recent footprint bars. */
  backfillPages: num(env.ORDERFLOW_BACKFILL_PAGES, 30, 0, 500),
  /** Trades above this quantile of recent trade sizes (by notional) count as large. */
  largeQuantile: num(env.ORDERFLOW_LARGE_QUANTILE, 0.995, 0.9, 0.99999),
  /** Symbols tracked at once; idle ones are evicted first. */
  maxSymbols: num(env.ORDERFLOW_MAX_SYMBOLS, 8, 1, 100),
  /** When at capacity, an idle symbol must be unused this long before another symbol may displace it. */
  evictAfterMs: num(env.ORDERFLOW_EVICT_AFTER_SEC, 120, 0, 3600) * 1000,
  /** When at capacity, a symbol that only REST requests keep alive can be displaced after this long, however often it is requested. */
  restLifeMs: num(env.ORDERFLOW_REST_LIFE_MIN, 10, 1, 24 * 60) * 60_000,
  /** A symbol nobody watches is dropped after this long. */
  idleMs: num(env.ORDERFLOW_IDLE_MIN, 10, 1, 24 * 60) * 60_000,
  /** Live footprint updates are pushed at most this often. */
  pushMs: 500,
};
