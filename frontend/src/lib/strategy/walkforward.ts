import type { EngineResult, EquityPoint, OpenTrade, Trade } from "./engine";
import type { BacktestJob, BacktestOutput } from "./job";
import { computeMetrics, score, type Metrics, type RankMetric } from "./metrics";
import { applyParams, gridCombos, sliceAssets, stitchEquity, walkForwardWindows, type Combo, type ParamRange, type WalkForwardWindow } from "./optimizer";

export interface BatchRow {
  combo: Combo;
  metrics: Metrics;
}

/** Runs backtests; the UI passes worker-backed versions, tests pass synchronous ones. */
export interface Executor {
  batch(job: BacktestJob, combos: Combo[]): Promise<BatchRow[]>;
  run(job: BacktestJob): Promise<BacktestOutput>;
}

export interface WalkForwardOptions {
  folds: number;
  /** In-sample share of each window, e.g. 0.7. */
  isRatio: number;
  metric: RankMetric;
  /** Combos with fewer in-sample trades are skipped when picking the best. */
  minTrades: number;
  onFold?: (done: number, total: number) => void;
}

export interface FoldResult {
  window: WalkForwardWindow;
  best: Combo;
  inSample: Metrics;
  outOfSample: Metrics;
}

export interface WalkForwardResult {
  folds: FoldResult[];
  /** Out-of-sample segments chained together. */
  combined: EngineResult;
  metrics: Metrics;
  /** Annualized OOS return / annualized IS return (CAGR); near 1 means the edge held up out of sample. */
  efficiency: number | null;
}

/** Picks the best row by `metric`, preferring rows with enough trades. */
export function pickBest(rows: BatchRow[], metric: RankMetric, minTrades: number): BatchRow | null {
  const ranked = (list: BatchRow[]) => [...list].sort((a, b) => score(b.metrics, metric) - score(a.metrics, metric))[0] ?? null;
  return ranked(rows.filter((r) => r.metrics.trades >= minTrades)) ?? ranked(rows);
}

/**
 * Rolling walk-forward: for each window, grid-search the in-sample part, then
 * trade the best parameters on the following out-of-sample part (with the
 * in-sample bars as indicator warm-up). Only out-of-sample results count.
 */
export async function walkForward(job: BacktestJob, ranges: ParamRange[], opts: WalkForwardOptions, exec: Executor): Promise<WalkForwardResult> {
  // A date range's warm-up bars (before startTime) are not part of any window.
  const from = job.config.startTime ?? -Infinity;
  const timeline = job.assets[0]?.candles.filter((c) => c.time >= from).map((c) => c.time) ?? [];
  const windows = walkForwardWindows(timeline, opts.folds, opts.isRatio);
  if (windows.length === 0) throw new Error("Not enough history for that many folds. Load more bars or use fewer folds.");
  const combos = gridCombos(ranges);
  if (combos.length === 0) throw new Error("Choose at least one parameter range.");

  const folds: FoldResult[] = [];
  const segments: EquityPoint[][] = [];
  const benchSegments: EquityPoint[][] = [];
  const trades: Trade[] = [];
  let exposedBars = 0;
  let fees = 0;
  let slippage = 0;
  let funding = 0;
  let liquidations = 0;
  let intrabarBars = 0;
  let isCagr = 0;
  let isYears = 0;

  let open: OpenTrade[] = [];

  for (const [k, w] of windows.entries()) {
    // Each fold is flattened at its end so the next starts from cash; only the last fold can end with an open position.
    const lastFold = k === windows.length - 1;
    const isJob: BacktestJob = { ...job, assets: sliceAssets(job.assets, w.isStart, w.isEnd), config: { ...job.config, startTime: undefined } };
    const best = pickBest(await exec.batch(isJob, combos), opts.metric, opts.minTrades);
    if (!best) throw new Error("The in-sample search produced no results.");
    const oos = await exec.run({
      ...job,
      source: applyParams(job.source, best.combo),
      assets: sliceAssets(job.assets, w.isStart, w.oosEnd),
      config: { ...job.config, startTime: w.oosStart, closeAtEnd: !lastFold },
    });
    if (lastFold) open = oos.result.open;
    folds.push({ window: w, best: best.combo, inSample: best.metrics, outOfSample: oos.metrics });
    segments.push(oos.result.equity);
    benchSegments.push(oos.result.benchmark);
    trades.push(...oos.result.trades);
    exposedBars += oos.result.exposedBars;
    fees += oos.result.fees;
    slippage += oos.result.slippage;
    funding += oos.result.funding ?? 0;
    liquidations += oos.result.liquidations ?? 0;
    intrabarBars += oos.result.intrabarBars ?? 0;
    const years = (w.isEnd - w.isStart) / (365.25 * 86400);
    if (best.metrics.cagrPct != null) {
      isCagr += best.metrics.cagrPct * years;
      isYears += years;
    }
    opts.onFold?.(folds.length, windows.length);
  }

  const capital = job.config.capital;
  const combined: EngineResult = {
    symbols: job.assets.map((a) => a.symbol),
    capital,
    trades,
    open,
    equity: stitchEquity(segments, capital),
    benchmark: stitchEquity(benchSegments, capital),
    exposedBars,
    fees,
    slippage,
    funding,
    liquidations,
    intrabarBars,
  };
  const metrics = computeMetrics(combined, job.intervalSec);
  const isAvg = isYears > 0 ? isCagr / isYears : null;
  const efficiency = isAvg && metrics.cagrPct != null && isAvg > 0 ? metrics.cagrPct / isAvg : null;
  return { folds, combined, metrics, efficiency };
}
