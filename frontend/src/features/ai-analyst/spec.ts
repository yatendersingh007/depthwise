import { DEFAULT_BACKTEST, STRATEGIES, type BacktestSettings, type StrategyKey } from "@/lib/backtest";

/**
 * Shapes the AI analyst proposes. They mirror backend/src/ai/schemas.ts, which validates them before
 * they ever reach the browser; the guards here only protect against stale persisted data.
 *
 * StrategySpec v1 (JSON):
 *   { version: 1, name, description?, strategy: "maCross" | "rsiReversion" | "macdCross" | "bbReversion",
 *     params: { type, fast, slow } | { period, oversold, overbought } | { fast, slow, signal } | { period, mult },
 *     direction: "long" | "both", sizePct, feePct, stopPct, takePct }
 * It is BacktestSettings minus capital and history length, so it maps 1:1 onto the Strategy Tester.
 */

type Params = {
  maCross: BacktestSettings["maCross"];
  rsiReversion: BacktestSettings["rsiReversion"];
  macdCross: BacktestSettings["macdCross"];
  bbReversion: BacktestSettings["bbReversion"];
};

export type StrategySpec = {
  [K in StrategyKey]: {
    version: 1;
    name: string;
    description?: string;
    strategy: K;
    params: Params[K];
    direction: "long" | "both";
    sizePct: number;
    feePct: number;
    stopPct: number;
    takePct: number;
  };
}[StrategyKey];

export interface AlertProposal {
  symbol: string;
  price: number;
  direction: "above" | "below";
  note?: string;
}

export type Proposal = { kind: "alert"; data: AlertProposal } | { kind: "strategy"; data: StrategySpec };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const STRATEGY_KEYS = new Set<string>(STRATEGIES.map((s) => s.value));

export function isProposal(v: unknown): v is Proposal {
  if (!isObj(v) || !isObj(v.data)) return false;
  if (v.kind === "alert") return typeof v.data.symbol === "string" && typeof v.data.price === "number";
  if (v.kind === "strategy") return typeof v.data.strategy === "string" && STRATEGY_KEYS.has(v.data.strategy) && isObj(v.data.params);
  return false;
}

/** The Strategy Tester settings for a spec, keeping the user's capital and history length. */
export function toBacktestSettings(spec: StrategySpec, base: BacktestSettings = DEFAULT_BACKTEST): BacktestSettings {
  return {
    ...base,
    strategy: spec.strategy,
    [spec.strategy]: spec.params,
    direction: spec.direction,
    sizePct: spec.sizePct,
    feePct: spec.feePct,
    stopPct: spec.stopPct,
    takePct: spec.takePct,
  };
}

/** e.g. "EMA 9 / 21" or "RSI 14 · 30 / 70". */
export function describeParams(spec: StrategySpec): string {
  switch (spec.strategy) {
    case "maCross":
      return `${spec.params.type.toUpperCase()} ${spec.params.fast} / ${spec.params.slow}`;
    case "rsiReversion":
      return `RSI ${spec.params.period} · ${spec.params.oversold} / ${spec.params.overbought}`;
    case "macdCross":
      return `MACD ${spec.params.fast}, ${spec.params.slow}, ${spec.params.signal}`;
    case "bbReversion":
      return `BB ${spec.params.period} · ${spec.params.mult}σ`;
  }
}

export const strategyLabel = (key: StrategyKey) => STRATEGIES.find((s) => s.value === key)?.label ?? key;
