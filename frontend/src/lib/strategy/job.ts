import { runEngine, type AssetData, type EngineConfig, type EngineResult } from "./engine";
import { computeMetrics, type Metrics } from "./metrics";
import { specStrategy } from "./rules";
import { compileScript, scriptStrategy, type FunctionConstructorLike, type ScriptSource } from "./script";
import type { StrategySpec } from "./spec";

/** What to backtest: a no-code spec or a script. */
export type StrategySource = { kind: "rules"; spec: StrategySpec } | { kind: "script"; script: ScriptSource };

export interface BacktestJob {
  source: StrategySource;
  assets: AssetData[];
  config: EngineConfig;
  /** Bar length, for annualized metrics. */
  intervalSec: number;
}

export interface BacktestOutput {
  result: EngineResult;
  metrics: Metrics;
  logs: string[];
}

/**
 * Runs one backtest synchronously. Script sources are compiled with `Fn`
 * (the worker passes the Function constructor it captured before locking the
 * global scope down).
 */
export function runJob(job: BacktestJob, Fn: FunctionConstructorLike = Function as unknown as FunctionConstructorLike): BacktestOutput {
  const logs: string[] = [];
  const strategy =
    job.source.kind === "rules"
      ? specStrategy(job.source.spec, job.assets)
      : scriptStrategy(compileScript(job.source.script.code, Fn), job.source.script, job.assets, logs);
  const result = runEngine(job.assets, strategy, job.config);
  return { result, metrics: computeMetrics(result, job.intervalSec), logs };
}
