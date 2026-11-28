import { useSyncExternalStore } from "react";
import { onRemoteStateApplied } from "./cloudSync";
import { loadJson, saveJson } from "./storage";
import { DRAWINGS_UI_KEY } from "./storageKeys";

/**
 * Canvas-wide hide and lock switches, each with its own scope. Drawings,
 * indicators and paper-trading lines read their flag here, so one popover
 * (features/drawings/CanvasControls.tsx) can drive all three. The key is
 * `tradeview:*`, so cloud sync mirrors it.
 */

export const CANVAS_MODES_KEY = "tradeview:canvas-modes";
/** Where the drawing flags lived before scopes existed; read once as a fallback. */
const LEGACY_PREFS_KEY = DRAWINGS_UI_KEY;

export const HIDE_SCOPES = ["drawings", "indicators", "positions"] as const;
export const LOCK_SCOPES = ["drawings", "indicators"] as const;
export type HideScope = (typeof HIDE_SCOPES)[number];
export type LockScope = (typeof LOCK_SCOPES)[number];

export interface CanvasModes {
  hidden: Record<HideScope, boolean>;
  locked: Record<LockScope, boolean>;
}

export const SCOPE_LABELS: Record<HideScope, string> = {
  drawings: "Drawings",
  indicators: "Indicators",
  positions: "Positions & orders",
};

export const DEFAULT_CANVAS_MODES: CanvasModes = {
  hidden: { drawings: false, indicators: false, positions: false },
  locked: { drawings: false, indicators: false },
};

// ---- pure helpers (tested) -------------------------------------------------------

/** True when every scope of the group is on. */
export const allOn = (flags: Record<string, boolean>) => Object.values(flags).every(Boolean);

/** "All" toggle: turns every scope on unless all are already on, then turns them all off. */
export function toggleAll<K extends string>(flags: Record<K, boolean>): Record<K, boolean> {
  const next = !allOn(flags);
  return Object.fromEntries(Object.keys(flags).map((k) => [k, next])) as Record<K, boolean>;
}

export function toggleScope<K extends string>(flags: Record<K, boolean>, scope: K): Record<K, boolean> {
  return { ...flags, [scope]: !flags[scope] };
}

/** Reads a stored value, keeping only known boolean flags. `legacy` is the old drawings prefs. */
export function normalizeCanvasModes(raw: unknown, legacy?: unknown): CanvasModes {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<Record<keyof CanvasModes, Record<string, unknown>>>;
  const old = (typeof legacy === "object" && legacy !== null ? legacy : {}) as { allHidden?: unknown; allLocked?: unknown };
  const fresh = typeof raw !== "object" || raw === null;
  const hidden = { ...DEFAULT_CANVAS_MODES.hidden };
  const locked = { ...DEFAULT_CANVAS_MODES.locked };
  for (const s of HIDE_SCOPES) hidden[s] = r.hidden?.[s] === true;
  for (const s of LOCK_SCOPES) locked[s] = r.locked?.[s] === true;
  if (fresh) {
    hidden.drawings = old.allHidden === true;
    locked.drawings = old.allLocked === true;
  }
  return { hidden, locked };
}

/** Short status line for the rail button, e.g. "Hidden: Drawings, Indicators". */
export function canvasModesSummary(m: CanvasModes): string {
  const on = (flags: Record<string, boolean>) =>
    Object.entries(flags)
      .filter(([, v]) => v)
      .map(([k]) => SCOPE_LABELS[k as HideScope]);
  const parts: string[] = [];
  const h = on(m.hidden);
  const l = on(m.locked);
  if (h.length) parts.push(`Hidden: ${h.join(", ")}`);
  if (l.length) parts.push(`Locked: ${l.join(", ")}`);
  return parts.length ? parts.join(" · ") : "Everything shown and editable";
}

// ---- store ---------------------------------------------------------------------------

let state: CanvasModes = DEFAULT_CANVAS_MODES;
const listeners = new Set<() => void>();
let installed = false;

function read(): CanvasModes {
  return normalizeCanvasModes(loadJson<unknown>(CANVAS_MODES_KEY, null), loadJson<unknown>(LEGACY_PREFS_KEY, {}));
}

function emit(next: CanvasModes) {
  state = next;
  listeners.forEach((fn) => fn());
}

function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  emit(read());
  onRemoteStateApplied((keys) => {
    if (keys.includes(CANVAS_MODES_KEY)) emit(read());
  });
}

export function subscribeCanvasModes(fn: () => void) {
  install();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getCanvasModes(): CanvasModes {
  install();
  return state;
}

const snapshot = () => state;

export const useCanvasModes = (): CanvasModes => useSyncExternalStore(subscribeCanvasModes, snapshot, () => DEFAULT_CANVAS_MODES);

export function setCanvasModes(patch: Partial<CanvasModes>) {
  const next = { ...getCanvasModes(), ...patch };
  emit(next);
  saveJson(CANVAS_MODES_KEY, next);
}

export const toggleHidden = (scope: HideScope | "all") =>
  setCanvasModes({ hidden: scope === "all" ? toggleAll(getCanvasModes().hidden) : toggleScope(getCanvasModes().hidden, scope) });

export const toggleLocked = (scope: LockScope | "all") =>
  setCanvasModes({ locked: scope === "all" ? toggleAll(getCanvasModes().locked) : toggleScope(getCanvasModes().locked, scope) });

/** Every indicator series hidden while the indicators scope is hidden; the stored list is left as is. */
export function drawnIndicators<T extends { visible: boolean }>(list: readonly T[], hidden: boolean): readonly T[] {
  return hidden ? list.map((i) => (i.visible ? { ...i, visible: false } : i)) : list;
}

/** A drawing can be dragged, nudged or deleted unless it or the drawings scope is locked. */
export const drawingMovable = (d: { locked?: boolean }, m: CanvasModes) => !d.locked && !m.locked.drawings;

/** Indicator edits are refused while the indicators scope is locked. */
export const indicatorsEditable = (m: CanvasModes) => !m.locked.indicators;

/** What a cell shows for paper-trading lines: none while positions & orders are hidden. */
export function shownOrderLines<T>(lines: T[], m: CanvasModes): T[] {
  return m.hidden.positions ? [] : lines;
}
