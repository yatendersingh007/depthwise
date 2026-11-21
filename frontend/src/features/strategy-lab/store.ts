import { useSyncExternalStore } from "react";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { loadJson, saveJson } from "@/lib/storage";
import type { BacktestOutput, StrategySource } from "@/lib/strategy/job";
import { RANK_METRICS, type RankMetric } from "@/lib/strategy/metrics";
import type { ParamRange } from "@/lib/strategy/optimizer";
import type { ScriptSource } from "@/lib/strategy/script";
import { parseStrategySpec, type StrategySpec } from "@/lib/strategy/spec";
import { DEFAULT_SPEC, SCRIPT_TEMPLATE } from "@/lib/strategy/templates";
import type { BatchRow, WalkForwardResult } from "@/lib/strategy/walkforward";
import type { FillModel } from "@/lib/strategy/engine";
import type { Interval } from "@/lib/types";

/** Strategy Lab state: persisted preferences plus the latest results, shared by the dock tab, the expanded view and the chart markers. */

export const STORAGE_KEY = "tradeview:strategy-lab";
export const MAX_PORTFOLIO = 8;
export const MAX_LIBRARY = 30;

export interface LabSettings {
  capital: number;
  commissionPct: number;
  slippageBps: number;
  slippageTicks: number;
  /** 0 = estimate from prices. */
  tickSize: number;
  fill: FillModel;
  /** Bars of history; 0 = all (capped). */
  bars: number;
  portfolio: boolean;
  symbols: string[];
}

export const DEFAULT_SETTINGS: LabSettings = {
  capital: 10_000,
  commissionPct: 0.1,
  slippageBps: 2,
  slippageTicks: 1,
  tickSize: 0,
  fill: "nextOpen",
  bars: 5000,
  portfolio: false,
  symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
};

export interface SavedStrategy {
  id: string;
  name: string;
  source: StrategySource;
  savedAt: number;
}

export interface LabPrefs {
  mode: StrategySource["kind"];
  spec: StrategySpec;
  script: ScriptSource;
  settings: LabSettings;
  library: SavedStrategy[];
  ranges: ParamRange[];
  metric: RankMetric;
  minTrades: number;
  folds: number;
  /** In-sample share of each walk-forward window, percent. */
  isPct: number;
  showMarkers: boolean;
}

const DEFAULT_PREFS: LabPrefs = {
  mode: "rules",
  spec: DEFAULT_SPEC,
  script: SCRIPT_TEMPLATE,
  settings: DEFAULT_SETTINGS,
  library: [],
  ranges: [],
  metric: "sharpe",
  minTrades: 5,
  folds: 4,
  isPct: 70,
  showMarkers: true,
};

/** What a result was computed on. */
export interface RunContext {
  symbols: string[];
  interval: Interval;
  bars: number;
  first: number;
  last: number;
  complete: boolean;
}

export type Task<T> =
  | { status: "idle" }
  | { status: "loading" | "running"; done: number; total: number; label: string }
  | { status: "done"; value: T; context: RunContext }
  | { status: "error"; message: string };

export interface OptimizeValue {
  rows: BatchRow[];
  ranges: ParamRange[];
  metric: RankMetric;
}

export interface LabState {
  prefs: LabPrefs;
  backtest: Task<BacktestOutput>;
  optimize: Task<OptimizeValue>;
  walk: Task<WalkForwardResult>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isSaved = (v: unknown): v is SavedStrategy =>
  isObj(v) && typeof v.id === "string" && typeof v.name === "string" && isObj(v.source) && (v.source.kind === "rules" || v.source.kind === "script");
const num = (v: unknown, min: number, max: number, fallback: number) => (typeof v === "number" && v >= min && v <= max ? v : fallback);
const isRange = (v: unknown): v is ParamRange =>
  isObj(v) && typeof v.path === "string" && typeof v.label === "string" && [v.from, v.to, v.step].every((n) => typeof n === "number" && Number.isFinite(n));

/** Restores saved prefs, dropping anything invalid (old versions, hand edits, sync from another build). */
function readPrefs(): LabPrefs {
  const raw = loadJson<Partial<LabPrefs> | null>(STORAGE_KEY, null);
  if (!raw || typeof raw !== "object") return DEFAULT_PREFS;
  const parsed = parseStrategySpec(raw.spec);
  const script =
    raw.script && typeof raw.script.code === "string" && raw.script.params && typeof raw.script.params === "object" ? raw.script : DEFAULT_PREFS.script;
  return {
    ...DEFAULT_PREFS,
    ...raw,
    mode: raw.mode === "script" ? "script" : "rules",
    spec: parsed.ok ? parsed.spec : DEFAULT_SPEC,
    script,
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings ?? {}) },
    library: Array.isArray(raw.library) ? raw.library.filter(isSaved).slice(0, MAX_LIBRARY) : [],
    ranges: Array.isArray(raw.ranges) ? raw.ranges.filter(isRange) : [],
    metric: RANK_METRICS.some((m) => m.key === raw.metric) ? raw.metric! : DEFAULT_PREFS.metric,
    minTrades: num(raw.minTrades, 0, 10_000, DEFAULT_PREFS.minTrades),
    folds: num(raw.folds, 2, 12, DEFAULT_PREFS.folds),
    isPct: num(raw.isPct, 50, 90, DEFAULT_PREFS.isPct),
  };
}

let state: LabState | null = null;
const listeners = new Set<() => void>();
let syncHooked = false;

function get(): LabState {
  if (!state) {
    state = { prefs: typeof window === "undefined" ? DEFAULT_PREFS : readPrefs(), backtest: { status: "idle" }, optimize: { status: "idle" }, walk: { status: "idle" } };
    if (typeof window !== "undefined" && !syncHooked) {
      syncHooked = true;
      onRemoteStateApplied((keys) => {
        if (keys.includes(STORAGE_KEY)) set({ prefs: readPrefs() }, false);
      });
    }
  }
  return state;
}

function set(patch: Partial<LabState>, persist = "prefs" in patch) {
  state = { ...get(), ...patch };
  if (persist) saveJson(STORAGE_KEY, state.prefs);
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const getLabState = get;
export const subscribeLab = subscribe;
export const useLab = (): LabState => useSyncExternalStore(subscribe, get, get);

export function updatePrefs(patch: Partial<LabPrefs> | ((p: LabPrefs) => Partial<LabPrefs>)) {
  const prefs = get().prefs;
  set({ prefs: { ...prefs, ...(typeof patch === "function" ? patch(prefs) : patch) } });
}

export const updateSettings = (patch: Partial<LabSettings>) => updatePrefs((p) => ({ settings: { ...p.settings, ...patch } }));

export function setTask<K extends "backtest" | "optimize" | "walk">(key: K, task: LabState[K]) {
  set({ [key]: task } as Partial<LabState>, false);
}

/** The strategy currently being edited. */
export const currentSource = (p: LabPrefs): StrategySource => (p.mode === "rules" ? { kind: "rules", spec: p.spec } : { kind: "script", script: p.script });
