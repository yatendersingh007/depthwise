import { useSyncExternalStore } from "react";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { uid } from "@/lib/drawings";
import { loadJson, saveJson } from "@/lib/storage";
import { normalizeMap, normalizeSizing, type Drawing, type DrawingMap, type DrawingType, type PositionSizing } from "./model";
import { normalizeKeymap, type Keymap } from "./shortcuts";
import { GROUPS, TOOLS, isPlanner, toolDef, type GroupId, type Tool } from "./tools";

/**
 * App-wide drawing state: drawings per symbol with undo/redo, the armed tool
 * and rail preferences. Canvas-wide hide/lock live in lib/canvasModes. A tiny external store so the rail, every chart cell
 * and the sidebar panel share it without touching page.tsx. Both keys are
 * `tradeview:*`, so cloud sync mirrors them automatically.
 */

export const DRAWINGS_KEY = "tradeview:drawings";
export const PREFS_KEY = "tradeview:drawings-ui";
const UNDO_LIMIT = 100;

/** Snap strength: off, soft (only when the pointer is near a bar's open, high, low or close) or hard (always). */
export type SnapMode = "off" | "soft" | "hard";
export const SNAP_MODES: readonly SnapMode[] = ["off", "soft", "hard"];
export const SNAP_LABELS: Record<SnapMode, string> = { off: "Off", soft: "Soft", hard: "Hard" };

/** The next snap mode for the snap key: Off, Soft, Hard, then Off again. */
export const nextSnap = (m: SnapMode): SnapMode => SNAP_MODES[(SNAP_MODES.indexOf(m) + 1) % SNAP_MODES.length];

export interface Prefs {
  /** Snap anchors to bar prices (holding Ctrl flips it while drawing). */
  snap: SnapMode;
  /** Snapping also reaches the values of price-pane indicator lines (moving averages, bands) at that bar. */
  snapIndicators: boolean;
  /** Keep the armed tool after each drawing (Esc goes back to the cursor). */
  sticky: boolean;
  /** Side a new trade planner starts on. */
  plannerSide: "long" | "short";
  /** The user's key overrides (see shortcuts.ts). */
  keymap: Keymap;
  /** Account and risk last used on a trade planner; new ones start from it. */
  sizing: PositionSizing | null;
  /** Last tool used in each rail group (what the group button arms). */
  groupTool: Record<GroupId, DrawingType>;
}

export interface DrawingsState {
  /** False until the saved drawings were read (first subscription in the browser). */
  ready: boolean;
  /** Saved drawings that could not be read and were skipped. */
  dropped: number;
  present: DrawingMap;
  past: DrawingMap[];
  future: DrawingMap[];
  tool: Tool;
  prefs: Prefs;
  /**
   * Drawings proposed but not applied (an AI analyst proposal being previewed): painted translucent
   * on charts of `symbol`, never hit, saved or part of undo.
   */
  ghost: { symbol: string; key: string; drawings: Drawing[] } | null;
}

const DEFAULT_GROUP_TOOL = Object.fromEntries(GROUPS.map((g) => [g.id, TOOLS.find((t) => t.group === g.id && !t.hidden)!.id])) as Record<GroupId, DrawingType>;
export const DEFAULT_PREFS: Prefs = { snap: "off", snapIndicators: false, sticky: false, plannerSide: "long", keymap: {}, sizing: null, groupTool: DEFAULT_GROUP_TOOL };
const INITIAL: DrawingsState = { ready: false, dropped: 0, present: {}, past: [], future: [], tool: "cursor", prefs: DEFAULT_PREFS, ghost: null };

let state = INITIAL;
const listeners = new Set<() => void>();
let installed = false;

function set(next: DrawingsState) {
  state = next;
  listeners.forEach((fn) => fn());
}

/** Validates stored prefs; older saves had a `magnet` boolean, which maps to hard snap. */
export function normalizePrefs(raw: Partial<Prefs> & { magnet?: unknown }): Prefs {
  const groupTool = { ...DEFAULT_GROUP_TOOL };
  for (const g of GROUPS) {
    const id = raw.groupTool?.[g.id];
    if (id && TOOLS.some((t) => t.id === id && t.group === g.id && !t.hidden)) groupTool[g.id] = id;
  }
  const snap = SNAP_MODES.includes(raw.snap as SnapMode) ? (raw.snap as SnapMode) : raw.magnet === true ? "hard" : "off";
  return {
    snap,
    snapIndicators: raw.snapIndicators === true,
    sticky: raw.sticky === true,
    plannerSide: raw.plannerSide === "short" ? "short" : "long",
    keymap: normalizeKeymap(raw.keymap),
    sizing: normalizeSizing(raw.sizing),
    groupTool,
  };
}

const readPrefs = () => normalizePrefs(loadJson<Partial<Prefs>>(PREFS_KEY, {}));

function readDrawings() {
  return normalizeMap(loadJson<unknown>(DRAWINGS_KEY, {}));
}

/**
 * Undo history after another device's drawings arrive: symbols the remote
 * changed take the remote value in every past and future step, so undo and
 * redo keep working on the rest and never bring back what the remote replaced.
 */
export function rebaseHistory(prev: DrawingMap, next: DrawingMap, past: DrawingMap[], future: DrawingMap[]) {
  const symbols = new Set([...Object.keys(prev), ...Object.keys(next)]);
  const changed = [...symbols].filter((s) => JSON.stringify(prev[s] ?? null) !== JSON.stringify(next[s] ?? null));
  if (changed.length === 0) return { past, future };
  const rebase = (snap: DrawingMap): DrawingMap => {
    const out = { ...snap };
    for (const s of changed) {
      if (next[s]) out[s] = next[s];
      else delete out[s];
    }
    return out;
  };
  return { past: past.map(rebase), future: future.map(rebase) };
}

function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const { map, dropped } = readDrawings();
  set({ ...state, ready: true, dropped, present: map, prefs: readPrefs() });
  // Another device won: take its drawings and re-base local undo history onto them.
  onRemoteStateApplied((keys) => {
    if (keys.includes(DRAWINGS_KEY)) {
      const { map, dropped } = readDrawings();
      previewBase = null;
      set({ ...state, dropped, present: map, ...rebaseHistory(state.present, map, state.past, state.future) });
    }
    if (keys.includes(PREFS_KEY)) set({ ...state, prefs: readPrefs() });
  });
}

function subscribe(fn: () => void) {
  install();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const getDrawingsState = () => state;
export const subscribeDrawings = subscribe;

/** Reads the store in React; re-renders on every change. */
export function useDrawings(): DrawingsState {
  return useSyncExternalStore(subscribe, getDrawingsState, () => INITIAL);
}

/** Drops empty lists so the synced value stays small. */
function compactMap(map: DrawingMap): DrawingMap {
  return Object.fromEntries(Object.entries(map).filter(([, list]) => list.length > 0));
}

function setPresent(present: DrawingMap, history: Pick<DrawingsState, "past" | "future">) {
  set({ ...state, present, ...history });
  saveJson(DRAWINGS_KEY, present);
}

const NONE: Drawing[] = [];
export const drawingsFor = (symbol: string): Drawing[] => state.present[symbol] ?? NONE;

/** Replaces a symbol's drawings as one undoable step. */
export function commitDrawings(symbol: string, list: Drawing[]) {
  settlePreview();
  const present = compactMap({ ...state.present, [symbol]: list });
  setPresent(present, { past: [...state.past, state.present].slice(-UNDO_LIMIT), future: [] });
}

export function updateDrawing(symbol: string, id: string, patch: Partial<Drawing>) {
  commitDrawings(
    symbol,
    drawingsFor(symbol).map((d) => (d.id === id ? { ...d, ...patch } : d)),
  );
}

// --- Live edits (a slider drag): many changes on screen, one undo step ---------------------
let previewBase: DrawingMap | null = null;

/** Shows a change right away without adding an undo step; `settlePreview` records the whole run as one. */
export function previewDrawing(symbol: string, id: string, patch: Partial<Drawing>) {
  previewBase ??= state.present;
  set({ ...state, present: compactMap({ ...state.present, [symbol]: drawingsFor(symbol).map((d) => (d.id === id ? { ...d, ...patch } : d)) }) });
}

/** Ends a run of previews: saves it and adds one undo step (none if nothing changed). */
export function settlePreview() {
  const base = previewBase;
  if (!base) return;
  previewBase = null;
  if (base === state.present) return;
  setPresent(state.present, { past: [...state.past, base].slice(-UNDO_LIMIT), future: [] });
}

export function removeDrawing(symbol: string, id: string) {
  commitDrawings(
    symbol,
    drawingsFor(symbol).filter((d) => d.id !== id),
  );
}

/** What Clear would do on a symbol: drawings it removes and locked ones it keeps. */
export function clearCounts(list: readonly Drawing[], includeLocked: boolean, allLocked = false) {
  const locked = list.filter((d) => d.locked || allLocked).length;
  return { remove: includeLocked ? list.length : list.length - locked, keep: includeLocked ? 0 : locked };
}

/**
 * Removes a symbol's drawings as one undoable step. Locked drawings (each
 * drawing's lock, or `allLocked` from the canvas lock) stay unless
 * `includeLocked`. Returns how many were removed.
 */
export function clearDrawings(symbol: string, includeLocked: boolean, allLocked = false): number {
  const list = drawingsFor(symbol);
  const keep = includeLocked ? [] : list.filter((d) => d.locked || allLocked);
  if (keep.length === list.length) return 0;
  commitDrawings(symbol, keep);
  return list.length - keep.length;
}

/** Adds an unlocked, visible copy of `d` at `points` and returns it. */
export function cloneDrawing(symbol: string, d: Drawing, points: Drawing["points"]): Drawing {
  const { locked: _locked, hidden: _hidden, source: _source, ...rest } = d;
  const copy: Drawing = { ...rest, id: uid(), points };
  commitDrawings(symbol, [...drawingsFor(symbol), copy]);
  return copy;
}

export function undo() {
  settlePreview();
  if (state.past.length === 0) return;
  setPresent(state.past[state.past.length - 1], { past: state.past.slice(0, -1), future: [state.present, ...state.future] });
}

export function redo() {
  settlePreview();
  if (state.future.length === 0) return;
  setPresent(state.future[0], { past: [...state.past, state.present], future: state.future.slice(1) });
}

// --- Proposed drawings (preview, apply, discard) -------------------------------------------

/** Previews proposed drawings on `symbol`'s charts; `key` names the proposal (one preview at a time). */
export function showGhost(symbol: string, key: string, drawings: Drawing[]) {
  set({ ...state, ghost: { symbol, key, drawings } });
}

/** Ends the preview of proposal `key` (any preview when omitted). */
export function clearGhost(key?: string) {
  if (!state.ghost || (key && state.ghost.key !== key)) return;
  set({ ...state, ghost: null });
}

/**
 * Adds drawings to `symbol` as one undoable step, each with a fresh id (a proposal can be applied
 * again after an undo without clashing). Returns the ids added.
 */
export function addDrawings(symbol: string, drawings: Drawing[]): string[] {
  const added = drawings.map((d) => ({ ...d, id: uid() }));
  commitDrawings(symbol, [...drawingsFor(symbol), ...added]);
  return added.map((d) => d.id);
}

/** Removes the given drawings from `symbol` as one undoable step (locked ones stay). Returns how many went. */
export function removeDrawings(symbol: string, ids: readonly string[]): number {
  const drop = new Set(ids);
  const list = drawingsFor(symbol);
  const keep = list.filter((d) => !drop.has(d.id) || d.locked);
  if (keep.length === list.length) return 0;
  commitDrawings(symbol, keep);
  return list.length - keep.length;
}

/** Arms a tool. `remember` (default) makes it what its rail group button arms next. */
export function setTool(tool: Tool, remember = true) {
  if (tool === state.tool) return;
  if (!remember) {
    // e.g. Shift+click measure: a one-off that leaves the rail as it was.
  } else if (tool !== "cursor" && tool !== "alert" && !isPlanner(tool)) {
    const group = toolDef(tool).group;
    if (state.prefs.groupTool[group] !== tool) {
      setPrefs({ groupTool: { ...state.prefs.groupTool, [group]: tool } });
    }
  } else if (tool !== "cursor" && tool !== "alert" && state.prefs.groupTool.planner !== "long") {
    setPrefs({ groupTool: { ...state.prefs.groupTool, planner: "long" } });
  }
  set({ ...state, tool });
}

export function setPrefs(patch: Partial<Prefs>) {
  const prefs = { ...state.prefs, ...patch };
  set({ ...state, prefs });
  saveJson(PREFS_KEY, prefs);
}
