import { fetchHistory } from "@/lib/api";
import { MAX_HISTORY_BARS } from "@/lib/backtest";
import { estimateTickSize, type AssetData } from "@/lib/strategy/engine";
import { buildAssumptions, historyShortfall } from "@/lib/strategy/assumptions";
import type { BacktestJob, StrategySource } from "@/lib/strategy/job";
import { gridCombos } from "@/lib/strategy/optimizer";
import { CancelledError, batchInWorkers, runInWorker, workerExecutor } from "@/lib/strategy/runner";
import { parseStrategySpec } from "@/lib/strategy/spec";
import { walkForward } from "@/lib/strategy/walkforward";
import { INTERVAL_SECONDS, intervalLabel, type Interval } from "@/lib/types";
import { currentSource, getLabState, setTask, type LabSettings, type RunContext } from "./store";

/** Per-symbol history cap in portfolio mode, to bound memory. */
const PORTFOLIO_MAX_BARS = 50_000;
const CACHE_LIMIT = 8;

const cache = new Map<string, { asset: Omit<AssetData, "tickSize">; complete: boolean }>();

/** Drops cached history so the next run fetches the latest candles. */
export const clearHistoryCache = () => cache.clear();

type Progress = (done: number, total: number, label: string) => void;

export const symbolsFor = (settings: LabSettings, focused: string) => (settings.portfolio && settings.symbols.length ? settings.symbols : [focused]);

async function loadAssets(symbols: string[], interval: Interval, settings: LabSettings, signal: AbortSignal, onProgress: Progress) {
  const cap = symbols.length > 1 ? PORTFOLIO_MAX_BARS : MAX_HISTORY_BARS;
  const bars = Math.min(settings.bars || cap, cap);
  const assets: AssetData[] = [];
  const symbolsComplete: boolean[] = [];
  let complete = true;
  for (const symbol of symbols) {
    const key = `${symbol}:${interval}:${bars}`;
    let hit = cache.get(key);
    if (!hit) {
      const { candles, complete: whole } = await fetchHistory(symbol, interval, bars, signal, (loaded, total) =>
        onProgress(loaded, total, `Loading ${symbol} history`),
      );
      if (candles.length === 0) throw new Error(`No history for ${symbol}.`);
      hit = { asset: { symbol, candles }, complete: whole };
      cache.set(key, hit);
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    }
    complete &&= hit.complete;
    symbolsComplete.push(hit.complete);
    assets.push({ ...hit.asset, tickSize: settings.tickSize > 0 ? settings.tickSize : estimateTickSize(hit.asset.candles) });
  }
  const first = Math.min(...assets.map((a) => a.candles[0].time));
  const last = Math.max(...assets.map((a) => a.candles[a.candles.length - 1].time));
  const loaded = Math.max(...assets.map((a) => a.candles.length));
  // A fixed bar count the history could not fill: warn. "All history" (0) never warns.
  const requested = settings.bars > 0 ? bars : 0;
  // In a portfolio, any symbol that ran out of history before the requested count counts.
  const short = requested > 0 && assets.some((a, k) => historyShortfall(requested, a.candles.length, symbolsComplete[k]));
  const base = { symbols, interval, bars: loaded, requested, maxBars: cap, first, last, complete, short };
  return { assets, base };
}

/** The Assumptions card of a run: the settings and spec it used, plus what history was actually tested. */
function assumptionsFor(base: Omit<RunContext, "assumptions">, settings: LabSettings, source: StrategySource, flattenFolds = false): RunContext {
  const assumptions = buildAssumptions({
    symbols: base.symbols,
    interval: intervalLabel(base.interval),
    capital: settings.capital,
    commissionPct: settings.commissionPct,
    slippageBps: settings.slippageBps,
    slippageTicks: settings.slippageTicks,
    fill: settings.fill,
    spec: source.kind === "rules" ? source.spec : null,
    requestedBars: base.requested,
    maxBars: base.maxBars,
    bars: base.bars,
    first: base.first,
    last: base.last,
    complete: base.complete,
    flattenFolds,
  });
  // The aggregate shortfall (any symbol) wins over the largest-symbol check inside buildAssumptions.
  if (base.short) {
    const row = assumptions.find((a) => a.key === "bars");
    if (row && !row.warn) {
      row.warn = true;
      row.value = `${row.value}. At least one symbol has less history than requested`;
    }
  }
  return { ...base, assumptions };
}

/** Builds the job for the strategy being edited, or throws a readable validation error. */
async function prepare(
  symbols: string[],
  interval: Interval,
  signal: AbortSignal,
  onProgress: Progress,
  flattenFolds = false,
): Promise<{ job: BacktestJob; context: RunContext }> {
  const prefs = getLabState().prefs;
  const source = currentSource(prefs);
  if (source.kind === "rules") {
    const parsed = parseStrategySpec(source.spec);
    if (!parsed.ok) throw new Error(`Fix the strategy first: ${parsed.errors.slice(0, 3).join("; ")}`);
  } else if (!source.script.code.trim()) throw new Error("Write an onBar(ctx, ta) function first.");
  const s = prefs.settings;
  const { assets, base } = await loadAssets(symbols, interval, s, signal, onProgress);
  const context = assumptionsFor(base, s, source, flattenFolds);
  return {
    job: {
      source,
      assets,
      config: { capital: s.capital, commissionPct: s.commissionPct, slippageBps: s.slippageBps, slippageTicks: s.slippageTicks, fill: s.fill },
      intervalSec: INTERVAL_SECONDS[interval],
    },
    context,
  };
}

const controllers: Partial<Record<"backtest" | "optimize" | "walk", AbortController>> = {};

function start(key: "backtest" | "optimize" | "walk") {
  controllers[key]?.abort();
  const ctrl = new AbortController();
  controllers[key] = ctrl;
  return ctrl;
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function cancel(key: "backtest" | "optimize" | "walk") {
  controllers[key]?.abort();
  controllers[key] = undefined;
  setTask(key, { status: "idle" });
}

export async function runBacktest(symbols: string[], interval: Interval) {
  const ctrl = start("backtest");
  const loading: Progress = (done, total, label) => {
    if (!ctrl.signal.aborted) setTask("backtest", { status: "loading", done, total, label });
  };
  loading(0, 0, "Loading history");
  try {
    const { job, context } = await prepare(symbols, interval, ctrl.signal, loading);
    setTask("backtest", { status: "running", done: 0, total: 0, label: "Running backtest" });
    const value = await runInWorker(job, ctrl.signal);
    if (!ctrl.signal.aborted) setTask("backtest", { status: "done", value, context });
  } catch (err) {
    if (!ctrl.signal.aborted && !(err instanceof CancelledError)) setTask("backtest", { status: "error", message: messageOf(err) });
  }
}

export async function runOptimize(symbols: string[], interval: Interval) {
  const ctrl = start("optimize");
  const { ranges, metric } = getLabState().prefs;
  try {
    const combos = gridCombos(ranges);
    if (combos.length === 0) throw new Error("Tick at least one parameter and give it a range.");
    const { job, context } = await prepare(symbols, interval, ctrl.signal, (done, total, label) =>
      setTask("optimize", { status: "loading", done, total, label }),
    );
    setTask("optimize", { status: "running", done: 0, total: combos.length, label: "Testing combinations" });
    const rows = await batchInWorkers(job, combos, ctrl.signal, (done) =>
      setTask("optimize", { status: "running", done, total: combos.length, label: "Testing combinations" }),
    );
    if (!ctrl.signal.aborted) setTask("optimize", { status: "done", value: { rows, ranges, metric }, context });
  } catch (err) {
    if (!ctrl.signal.aborted && !(err instanceof CancelledError)) setTask("optimize", { status: "error", message: messageOf(err) });
  }
}

export async function runWalkForward(symbols: string[], interval: Interval) {
  const ctrl = start("walk");
  const { ranges, metric, minTrades, folds, isPct } = getLabState().prefs;
  try {
    const { job, context } = await prepare(symbols, interval, ctrl.signal, (done, total, label) => setTask("walk", { status: "loading", done, total, label }), true);
    setTask("walk", { status: "running", done: 0, total: folds, label: "Walking forward" });
    const onFold = (done: number, total: number) => {
      if (!ctrl.signal.aborted) setTask("walk", { status: "running", done, total, label: "Walking forward" });
    };
    const value = await walkForward(job, ranges, { folds, isRatio: isPct / 100, metric, minTrades, onFold }, workerExecutor(ctrl.signal));
    if (!ctrl.signal.aborted) setTask("walk", { status: "done", value, context });
  } catch (err) {
    if (!ctrl.signal.aborted && !(err instanceof CancelledError)) setTask("walk", { status: "error", message: messageOf(err) });
  }
}
