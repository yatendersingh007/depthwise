import type { Notify } from "@/hooks/useToasts";
import { fetchHistory } from "@/lib/api";
import { MAX_HISTORY_BARS } from "@/lib/backtest";
import { formatPct } from "@/lib/format";
import { buildAssumptions, historyShortfall } from "@/lib/strategy/assumptions";
import { estimateTickSize, type AssetData, type EngineConfig, type FundingRate } from "@/lib/strategy/engine";
import type { BacktestJob, StrategySource } from "@/lib/strategy/job";
import { gridCombos } from "@/lib/strategy/optimizer";
import { WARMUP_BARS, barsInRange, describeRange, finerInterval, rangeProblem, resolveRange, type DateRange } from "@/lib/strategy/range";
import { CancelledError, batchInWorkers, runInWorker, workerExecutor } from "@/lib/strategy/runner";
import { parseStrategySpec } from "@/lib/strategy/spec";
import { walkForward } from "@/lib/strategy/walkforward";
import { INTERVAL_SECONDS, intervalLabel, type Candle, type Interval } from "@/lib/types";
import { fetchFundingRates, fetchRange } from "./history";
import { currentSource, getLabState, setTask, type LabSettings, type RunContext } from "./store";

/** Per-symbol history cap in portfolio mode, to bound memory. */
const PORTFOLIO_MAX_BARS = 50_000;
/** Finer candles loaded for intrabar precision, across all symbols. */
const INTRABAR_MAX_BARS = 150_000;
const CACHE_LIMIT = 12;

interface CachedHistory {
  candles: Candle[];
  /** The history reaches the market's first bar. */
  complete: boolean;
}
const cache = new Map<string, CachedHistory>();

const remember = (key: string, value: CachedHistory) => {
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
};

/** Drops cached history so the next run fetches the latest candles. */
export const clearHistoryCache = () => cache.clear();

type Progress = (done: number, total: number, label: string) => void;

export const symbolsFor = (settings: LabSettings, focused: string) => (settings.portfolio && settings.symbols.length ? settings.symbols : [focused]);

/** Toasts for finished runs (bound by the mounted Lab panel). */
let notifier: Notify | null = null;
export const setLabNotifier = (fn: Notify | null) => {
  notifier = fn;
};

/** "Now" for date presets, rounded down to the bar so repeated runs within a bar share cached history. */
const nowFor = (interval: Interval) => {
  const step = INTERVAL_SECONDS[interval];
  return Math.floor(Date.now() / 1000 / step) * step;
};

interface Loaded {
  assets: AssetData[];
  base: Omit<RunContext, "assumptions">;
  dates: DateRange | null;
  rangeText: string;
  fundingSource: "estimate" | "history" | "unavailable" | null;
  /** Settled funding rates per symbol, when loaded. */
  fundingHistory?: Record<string, FundingRate[]>;
  intrabarRequested: boolean;
}

async function loadAssets(symbols: string[], interval: Interval, settings: LabSettings, signal: AbortSignal, onProgress: Progress): Promise<Loaded> {
  const cap = symbols.length > 1 ? PORTFOLIO_MAX_BARS : MAX_HISTORY_BARS;
  const step = INTERVAL_SECONDS[interval];
  const now = nowFor(interval);
  const problem = rangeProblem(settings, now);
  if (problem) throw new Error(problem);
  const dates = resolveRange(settings, now);
  const label = intervalLabel(interval);

  let bars = cap;
  let requested = 0;
  if (dates) {
    requested = barsInRange(dates, interval);
    if (requested + WARMUP_BARS > cap) {
      throw new Error(`That range is ${requested.toLocaleString()} ${label} bars; the limit is ${cap.toLocaleString()} per symbol. Pick a shorter range or a higher timeframe.`);
    }
  } else if (settings.range === "bars" && settings.bars > 0) {
    bars = Math.min(settings.bars, cap);
    requested = bars;
  }

  const assets: AssetData[] = [];
  const symbolsShort: boolean[] = [];
  let complete = true;
  for (const symbol of symbols) {
    let candles: Candle[];
    let whole: boolean;
    if (dates) {
      const from = dates.start - WARMUP_BARS * step;
      const key = `${symbol}:${interval}:${from}:${dates.end}`;
      let hit = cache.get(key);
      if (!hit) {
        const loaded = await fetchRange(symbol, interval, from, dates.end, signal, (done, total) => onProgress(done, total, `Loading ${symbol} history`));
        hit = { candles: loaded, complete: loaded.length > 0 && loaded[0].time > from };
        remember(key, hit);
      }
      candles = hit.candles;
      whole = hit.complete;
      if (!candles.some((c) => c.time >= dates.start)) throw new Error(`No ${symbol} history in that range.`);
      // The market is younger than the range: trading starts at its first bar.
      symbolsShort.push(candles[0].time > dates.start);
    } else {
      const key = `${symbol}:${interval}:${bars}`;
      let hit = cache.get(key);
      if (!hit) {
        const h = await fetchHistory(symbol, interval, bars, signal, (loaded, total) => onProgress(loaded, total, `Loading ${symbol} history`));
        hit = { candles: h.candles, complete: h.complete };
        remember(key, hit);
      }
      candles = hit.candles;
      whole = hit.complete;
      if (candles.length === 0) throw new Error(`No history for ${symbol}.`);
      // A fixed bar count the history could not fill: warn. "All history" (0) never warns.
      symbolsShort.push(requested > 0 && historyShortfall(requested, candles.length, whole));
    }
    complete &&= whole;
    assets.push({ symbol, candles, tickSize: settings.tickSize > 0 ? settings.tickSize : estimateTickSize(candles) });
  }

  // What is actually traded: from the range start (warm-up bars excluded) to the last bar.
  const tested = (a: AssetData) => (dates ? a.candles.filter((c) => c.time >= dates.start) : a.candles);
  const first = Math.min(...assets.map((a) => tested(a)[0]?.time ?? Infinity));
  const last = Math.max(...assets.map((a) => a.candles[a.candles.length - 1].time));
  const loadedBars = Math.max(...assets.map((a) => tested(a).length));

  // Intrabar precision: finer candles over the tested span.
  let ltf: Interval | null = null;
  if (settings.intrabar) {
    ltf = finerInterval(interval, last + step - first, Math.floor(INTRABAR_MAX_BARS / symbols.length));
    if (ltf) {
      for (const a of assets) {
        const key = `${a.symbol}:${ltf}:${first}:${last + step - 1}`;
        let hit = cache.get(key);
        if (!hit) {
          const fine = await fetchRange(a.symbol, ltf, first, last + step - 1, signal, (done, total) =>
            onProgress(done, total, `Loading ${a.symbol} ${intervalLabel(ltf!)} candles for intrabar precision`),
          );
          hit = { candles: fine, complete: true };
          remember(key, hit);
        }
        a.intrabar = hit.candles;
      }
    }
  }

  // Perpetual funding: settled rates when asked for, the estimate otherwise or when they can't be loaded.
  let fundingSource: Loaded["fundingSource"] = null;
  let fundingHistory: Record<string, FundingRate[]> | undefined;
  if (settings.market === "perp") {
    fundingSource = "estimate";
    if (settings.fundingHistory) {
      onProgress(0, 0, "Loading funding rates");
      const history: Record<string, FundingRate[]> = {};
      try {
        for (const a of assets) history[a.symbol] = await fetchFundingRates(a.symbol, first, last, signal);
        fundingSource = "history";
        fundingHistory = history;
      } catch (err) {
        if (signal.aborted) throw err;
        fundingSource = "unavailable";
      }
    }
  }

  const short = symbolsShort.some(Boolean);
  const base = { symbols, interval, bars: loadedBars, requested, maxBars: cap, first, last, complete, short, intrabar: ltf };
  return {
    assets,
    base,
    dates,
    rangeText: describeRange(settings, dates, settings.bars, cap),
    fundingSource,
    fundingHistory,
    intrabarRequested: settings.intrabar,
  };
}

/** The Assumptions card of a run: the settings and spec it used, plus what history was actually tested. */
function assumptionsFor(loaded: Loaded, settings: LabSettings, source: StrategySource, flattenFolds = false): RunContext {
  const { base } = loaded;
  const assumptions = buildAssumptions({
    symbols: base.symbols,
    interval: intervalLabel(base.interval),
    capital: settings.capital,
    commissionPct: settings.commissionPct,
    makerFeePct: settings.makerFeePct,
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
    leverage: settings.leverage,
    maintenancePct: settings.maintenancePct,
    pyramiding: settings.pyramiding,
    funding: loaded.fundingSource ? { ratePct: settings.fundingPct, source: loaded.fundingSource } : null,
    intrabarInterval: base.intrabar ? intervalLabel(base.intrabar) : null,
    intrabarRequested: loaded.intrabarRequested,
    rangeText: loaded.rangeText,
  });
  // The aggregate shortfall (any symbol) wins over the largest-symbol check inside buildAssumptions.
  if (base.short) {
    const row = assumptions.find((a) => a.key === "bars");
    if (row && !row.warn) {
      row.warn = true;
      row.value = loaded.dates
        ? `${row.value}. At least one symbol's history starts after the range does, so its trading starts later`
        : `${row.value}. At least one symbol has less history than requested`;
    }
  }
  return { ...base, assumptions };
}

/** Engine settings from the Lab settings. */
export function engineConfig(s: LabSettings, startTime?: number, fundingHistory?: Record<string, FundingRate[]>): EngineConfig {
  return {
    capital: s.capital,
    commissionPct: s.commissionPct,
    makerCommissionPct: s.makerFeePct,
    slippageBps: s.slippageBps,
    slippageTicks: s.slippageTicks,
    fill: s.fill,
    ...(startTime != null ? { startTime } : {}),
    leverage: s.leverage,
    maintenancePct: s.maintenancePct,
    pyramiding: s.pyramiding,
    ...(s.market === "perp" ? { funding: { ratePct: s.fundingPct, ...(fundingHistory ? { history: fundingHistory } : {}) } } : {}),
  };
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
  const loaded = await loadAssets(symbols, interval, s, signal, onProgress);
  const context = assumptionsFor(loaded, s, source, flattenFolds);
  return {
    job: {
      source,
      assets: loaded.assets,
      config: engineConfig(s, loaded.dates?.start, loaded.fundingHistory),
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

export interface RunOptions {
  /** Show a toast when the run finishes or fails (explicit runs; not the auto-run while editing). */
  announce?: boolean;
}

export async function runBacktest(symbols: string[], interval: Interval, opts: RunOptions = {}) {
  const ctrl = start("backtest");
  const loading: Progress = (done, total, label) => {
    if (!ctrl.signal.aborted) setTask("backtest", { status: "loading", done, total, label });
  };
  loading(0, 0, "Loading history");
  try {
    const { job, context } = await prepare(symbols, interval, ctrl.signal, loading);
    setTask("backtest", { status: "running", done: 0, total: 0, label: "Running backtest" });
    const value = await runInWorker(job, ctrl.signal);
    if (ctrl.signal.aborted) return;
    setTask("backtest", { status: "done", value, context });
    if (opts.announce) {
      const m = value.metrics;
      notifier?.({
        kind: "fill",
        title: "Backtest finished",
        body: `${symbols.join(", ")} · ${intervalLabel(interval)}: ${m.trades.toLocaleString()} closed trade${m.trades === 1 ? "" : "s"}, net ${formatPct(m.netProfitPct)}${
          m.liquidations ? `, ${m.liquidations} liquidated` : ""
        }.`,
      });
    }
  } catch (err) {
    if (ctrl.signal.aborted || err instanceof CancelledError) return;
    setTask("backtest", { status: "error", message: messageOf(err) });
    if (opts.announce) notifier?.({ kind: "error", title: "Backtest failed", body: messageOf(err) });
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
    if (ctrl.signal.aborted) return;
    setTask("optimize", { status: "done", value: { rows, ranges, metric }, context });
    notifier?.({ kind: "fill", title: "Optimization finished", body: `${rows.length.toLocaleString()} combinations tested on ${symbols.join(", ")} · ${intervalLabel(interval)}.` });
  } catch (err) {
    if (ctrl.signal.aborted || err instanceof CancelledError) return;
    setTask("optimize", { status: "error", message: messageOf(err) });
    notifier?.({ kind: "error", title: "Optimization failed", body: messageOf(err) });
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
    if (ctrl.signal.aborted) return;
    setTask("walk", { status: "done", value, context });
    notifier?.({
      kind: "fill",
      title: "Walk-forward finished",
      body: `${value.folds.length} folds on ${symbols.join(", ")} · ${intervalLabel(interval)}: out-of-sample net ${formatPct(value.metrics.netProfitPct)}.`,
    });
  } catch (err) {
    if (ctrl.signal.aborted || err instanceof CancelledError) return;
    setTask("walk", { status: "error", message: messageOf(err) });
    notifier?.({ kind: "error", title: "Walk-forward failed", body: messageOf(err) });
  }
}
