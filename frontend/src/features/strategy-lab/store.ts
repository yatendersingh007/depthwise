import { useSyncExternalStore } from "react";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { loadJson, saveJson } from "@/lib/storage";
import { AI_STRATEGIES_KEY } from "@/lib/storageKeys";
import type { BacktestOutput, StrategySource } from "@/lib/strategy/job";
import { RANK_METRICS, type RankMetric } from "@/lib/strategy/metrics";
import type { ParamRange } from "@/lib/strategy/optimizer";
import type { ScriptSource } from "@/lib/strategy/script";
import { parseStrategySpec, type StrategySpec } from "@/lib/strategy/spec";
import type { Assumption } from "@/lib/strategy/assumptions";
import type { EquityPoint } from "@/lib/strategy/engine";
import type { Metrics } from "@/lib/strategy/metrics";
import { isRangePreset, type RangePreset } from "@/lib/strategy/range";
import { DEFAULT_SPEC, SCRIPT_TEMPLATE, parseLegacyPreset, presetToSpec, type LegacyPreset } from "@/lib/strategy/templates";
import type { BatchRow, WalkForwardResult } from "@/lib/strategy/walkforward";
import { DEFAULT_HIDDEN, sanitizeHidden, tradeKey, type ColumnId } from "@/lib/strategy/tradelog";
import type { FillModel } from "@/lib/strategy/engine";
import type { Interval } from "@/lib/types";
import { DOCK_TAB_ID } from "./constants";

/** Strategy Lab state: persisted preferences plus the latest results, shared by the dock tab, the expanded view and the chart markers. */

export const STORAGE_KEY = "tradeview:strategy-lab";
export const MAX_PORTFOLIO = 8;
export const MAX_LIBRARY = 30;

export interface LabSettings {
  capital: number;
  /** Taker commission: market orders and stops, percent per side. */
  commissionPct: number;
  /** Maker commission: take-profit limit fills, percent. */
  makerFeePct: number;
  slippageBps: number;
  slippageTicks: number;
  /** 0 = estimate from prices. */
  tickSize: number;
  fill: FillModel;
  /** What to test: a bar count, a calendar preset, all history or custom dates. */
  range: RangePreset;
  /** Bars of history for the "bars" range; 0 = all (capped). */
  bars: number;
  /** Custom range bounds, unix seconds (to: null = now). */
  from: number | null;
  to: number | null;
  /** Exposure cap as a multiple of equity; above 1 liquidations are simulated. */
  leverage: number;
  /** Maintenance margin, percent of position value. */
  maintenancePct: number;
  /** Extra same-side entries allowed on an open position. */
  pyramiding: number;
  /** Spot, or a perpetual future that pays/receives funding. */
  market: "spot" | "perp";
  /** Estimated funding per 8 hours, percent (longs pay when positive). */
  fundingPct: number;
  /** Use the exchange's settled funding rates where available. */
  fundingHistory: boolean;
  /** Check stops and targets on finer candles inside each bar. */
  intrabar: boolean;
  portfolio: boolean;
  symbols: string[];
}

export const DEFAULT_SETTINGS: LabSettings = {
  capital: 10_000,
  commissionPct: 0.1,
  makerFeePct: 0.1,
  slippageBps: 2,
  slippageTicks: 1,
  tickSize: 0,
  fill: "nextOpen",
  range: "bars",
  bars: 5000,
  from: null,
  to: null,
  leverage: 1,
  maintenancePct: 0.5,
  pyramiding: 0,
  market: "spot",
  fundingPct: 0.01,
  fundingHistory: true,
  intrabar: false,
  portfolio: false,
  symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
};

export const MAX_LEVERAGE = 125;
export const MAX_PYRAMIDING = 20;

/** Settings from storage or sync, with every field checked (older builds lack the newer ones). */
export function sanitizeSettings(raw: unknown): LabSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof LabSettings, unknown>>;
  const d = DEFAULT_SETTINGS;
  const n = (v: unknown, min: number, max: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fallback);
  const time = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
  const commissionPct = n(r.commissionPct, 0, 5, d.commissionPct);
  return {
    capital: n(r.capital, 1, 1e12, d.capital),
    commissionPct,
    // Before the maker/taker split there was one rate for every fill.
    makerFeePct: n(r.makerFeePct, 0, 5, commissionPct),
    slippageBps: n(r.slippageBps, 0, 500, d.slippageBps),
    slippageTicks: n(r.slippageTicks, 0, 1000, d.slippageTicks),
    tickSize: n(r.tickSize, 0, 1e6, d.tickSize),
    fill: r.fill === "close" ? "close" : "nextOpen",
    // Older builds had only a bar count, where 0 meant all history.
    range: isRangePreset(r.range) ? r.range : r.bars === 0 ? "all" : d.range,
    bars: n(r.bars, 1, 1e7, d.bars),
    from: time(r.from),
    to: time(r.to),
    leverage: n(r.leverage, 1, MAX_LEVERAGE, d.leverage),
    maintenancePct: n(r.maintenancePct, 0, 10, d.maintenancePct),
    pyramiding: Math.floor(n(r.pyramiding, 0, MAX_PYRAMIDING, d.pyramiding)),
    market: r.market === "perp" ? "perp" : "spot",
    fundingPct: n(r.fundingPct, -1, 1, d.fundingPct),
    fundingHistory: typeof r.fundingHistory === "boolean" ? r.fundingHistory : d.fundingHistory,
    intrabar: r.intrabar === true,
    portfolio: r.portfolio === true,
    symbols: Array.isArray(r.symbols) ? r.symbols.filter((x): x is string => typeof x === "string" && /^[A-Z0-9]{2,20}$/.test(x)).slice(0, MAX_PORTFOLIO) : d.symbols,
  };
}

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
  /** Trade-log columns the user hid (column chooser). */
  hiddenColumns: ColumnId[];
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
  hiddenColumns: [...DEFAULT_HIDDEN],
};

/** What a result was computed on. */
export interface RunContext {
  symbols: string[];
  interval: Interval;
  /** Bars loaded (largest symbol). */
  bars: number;
  /** Bars asked for per symbol; 0 = all available history (up to `maxBars`). */
  requested: number;
  maxBars: number;
  first: number;
  last: number;
  /** The loaded history reaches the market's first bar. */
  complete: boolean;
  /** Fewer bars exist than were requested. */
  short: boolean;
  /** The run's Assumptions card (also the CSV header). */
  assumptions: Assumption[];
  /** Finer candles used for intrabar precision, or null. */
  intrabar?: Interval | null;
}

/** A trade picked on the chart, in the trade log or on the equity curve; `from` says where, so the other side can follow. */
export interface TradeSelection {
  key: string;
  /** "table" and "equity" selections scroll the price chart to the trade; "chart" ones open the trade log. */
  from: "chart" | "table" | "equity";
}

/** A finished backtest pinned as "A" to compare later runs against (strategy-35). In memory only. */
export interface PinnedRun {
  label: string;
  symbols: string[];
  interval: Interval;
  capital: number;
  metrics: Metrics;
  equity: EquityPoint[];
  assumptions: Assumption[];
  pinnedAt: number;
}

/** Stable id of a trade (closed or open) within one run. */
export { tradeKey };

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
  selected: TradeSelection | null;
  pinned: PinnedRun | null;
  /** How many Strategy Lab views (the dock tab, the expanded view) are on screen. The chart's trade markers show only while one is. */
  viewers: number;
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
    settings: sanitizeSettings(raw.settings),
    library: Array.isArray(raw.library) ? raw.library.filter(isSaved).slice(0, MAX_LIBRARY) : [],
    ranges: Array.isArray(raw.ranges) ? raw.ranges.filter(isRange) : [],
    metric: RANK_METRICS.some((m) => m.key === raw.metric) ? raw.metric! : DEFAULT_PREFS.metric,
    minTrades: num(raw.minTrades, 0, 10_000, DEFAULT_PREFS.minTrades),
    folds: num(raw.folds, 2, 12, DEFAULT_PREFS.folds),
    isPct: num(raw.isPct, 50, 90, DEFAULT_PREFS.isPct),
    hiddenColumns: raw.hiddenColumns === undefined ? DEFAULT_PREFS.hiddenColumns : sanitizeHidden(raw.hiddenColumns),
  };
}

let state: LabState | null = null;
const listeners = new Set<() => void>();
let syncHooked = false;

function get(): LabState {
  if (!state) {
    state = {
      prefs: typeof window === "undefined" ? DEFAULT_PREFS : readPrefs(),
      backtest: { status: "idle" },
      optimize: { status: "idle" },
      walk: { status: "idle" },
      selected: null,
      pinned: null,
      viewers: 0,
    };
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
  // A new backtest result drops the selection, whose trade may no longer exist.
  set({ [key]: task, ...(key === "backtest" && task.status === "done" ? { selected: null } : {}) } as Partial<LabState>, false);
}

/**
 * A Strategy Lab view mounted (+1) or left (-1). The result stays in the store, but the chart's
 * trade markers are drawn only while a view is on screen: leaving the tab clears them, returning restores them.
 */
export const setLabViewing = (delta: 1 | -1) => set({ viewers: Math.max(0, get().viewers + delta) }, false);

/** Selects a trade (or clears with null). */
export const selectTrade = (selected: TradeSelection | null) => set({ selected }, false);

/** Pins a run as "A" (or clears with null). */
export const pinRun = (pinned: PinnedRun | null) => set({ pinned }, false);

/** Strategies the AI analyst saved (written by features/ai-analyst; read here to open them in the Lab). Key: AI_STRATEGIES_KEY. */

/** Presets the AI analyst saved that are still valid. */
export function readAiStrategies(): LegacyPreset[] {
  const raw = loadJson<unknown>(AI_STRATEGIES_KEY, []);
  return Array.isArray(raw) ? raw.map(parseLegacyPreset).filter((p): p is LegacyPreset => p !== null) : [];
}

/**
 * Loads a preset (e.g. an AI analyst proposal) into the rule builder as a spec,
 * carrying its commission into the settings. Returns false when it is not a
 * valid preset. The caller opens the Strategy Lab tab.
 */
export function openPresetInLab(input: unknown): boolean {
  const preset = parseLegacyPreset(input);
  if (!preset) return false;
  const parsed = parseStrategySpec(presetToSpec(preset));
  if (!parsed.ok) return false;
  updatePrefs((p) => ({
    mode: "rules",
    spec: parsed.spec,
    settings: preset.feePct != null && preset.feePct >= 0 && preset.feePct <= 5 ? { ...p.settings, commissionPct: preset.feePct } : p.settings,
  }));
  return true;
}

/**
 * One-call hand-off for other features (the AI analyst's "Open in Strategy Lab" button): loads the
 * preset into the rule builder and opens the Lab's dock tab via `useWorkspace().openDockTab`.
 * Returns false (and opens nothing) when the preset is not valid.
 */
export function openInStrategyLab(preset: unknown, openDockTab: (id: string) => void): boolean {
  if (!openPresetInLab(preset)) return false;
  openDockTab(DOCK_TAB_ID);
  return true;
}

/** The strategy currently being edited. */
export const currentSource = (p: LabPrefs): StrategySource => (p.mode === "rules" ? { kind: "rules", spec: p.spec } : { kind: "script", script: p.script });
