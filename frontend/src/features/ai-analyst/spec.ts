import { DEFAULT_BACKTEST, STRATEGIES, type BacktestSettings, type StrategyKey } from "@/lib/backtest";

/**
 * Shapes the AI analyst proposes. They mirror backend/src/ai/schemas.ts, which validates them before
 * they ever reach the browser; the guards here only protect against stale persisted data.
 *
 * StrategySpec v1 (JSON):
 *   { version: 1, name, description?, strategy: "maCross" | "rsiReversion" | "macdCross" | "bbReversion",
 *     params: { type, fast, slow } | { period, oversold, overbought } | { fast, slow, signal } | { period, mult },
 *     direction: "long" | "both", sizePct, feePct, stopPct, takePct }
 * It is BacktestSettings minus capital and history length, so it maps 1:1 onto the legacy backtest settings used by the Strategy Lab.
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

/** Drawing kinds the analyst can propose and their anchor counts (mirrors backend DRAWING_KINDS). */
export const DRAWING_KINDS = { hline: 1, trend: 2, ray: 2, rect: 2, priceRange: 2 } as const;
export type DrawingKind = keyof typeof DRAWING_KINDS;

export interface ProposedDrawing {
  kind: DrawingKind;
  points: { time: number; price: number }[];
  label?: string;
}

/** Lines and zones to preview on the chart, then apply (one undoable step, tagged AI) or discard. */
export interface DrawingProposal {
  symbol: string;
  title: string;
  note?: string;
  drawings: ProposedDrawing[];
}

export type Proposal = { kind: "alert"; data: AlertProposal } | { kind: "strategy"; data: StrategySpec } | { kind: "drawings"; data: DrawingProposal };

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** True for a drawing the chart can show: a known kind with the right number of finite points. */
export function isProposedDrawing(v: unknown): v is ProposedDrawing {
  if (!isObj(v) || typeof v.kind !== "string" || !(v.kind in DRAWING_KINDS) || !Array.isArray(v.points)) return false;
  return v.points.length === DRAWING_KINDS[v.kind as DrawingKind] && v.points.every((p) => isObj(p) && isNum(p.time) && isNum(p.price) && p.price > 0);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const STRATEGY_KEYS = new Set<string>(STRATEGIES.map((s) => s.value));

export function isProposal(v: unknown): v is Proposal {
  if (!isObj(v) || !isObj(v.data)) return false;
  if (v.kind === "alert") return typeof v.data.symbol === "string" && typeof v.data.price === "number";
  if (v.kind === "drawings")
    return typeof v.data.symbol === "string" && typeof v.data.title === "string" && Array.isArray(v.data.drawings) && v.data.drawings.length > 0 && v.data.drawings.every(isProposedDrawing);
  if (v.kind === "strategy") return typeof v.data.strategy === "string" && STRATEGY_KEYS.has(v.data.strategy) && isObj(v.data.params);
  return false;
}

/** The legacy backtest settings for a spec, keeping the user's capital and history length. */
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
