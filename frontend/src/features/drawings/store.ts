import { useSyncExternalStore } from "react";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { uid } from "@/lib/drawings";
import { loadJson, saveJson } from "@/lib/storage";
import { normalizeMap, normalizeSizing, type Drawing, type DrawingMap, type DrawingType, type PositionSizing } from "./model";
import { GROUPS, TOOLS, toolDef, type GroupId, type Tool } from "./tools";

/**
 * App-wide drawing state: drawings per symbol with undo/redo, the armed tool
 * and rail preferences. Canvas-wide hide/lock live in lib/canvasModes. A tiny external store so the rail, every chart cell
 * and the sidebar panel share it without touching page.tsx. Both keys are
 * `tradeview:*`, so cloud sync mirrors them automatically.
 */

export const DRAWINGS_KEY = "tradeview:drawings";
const PREFS_KEY = "tradeview:drawings-ui";
const UNDO_LIMIT = 100;

export interface Prefs {
  /** Snap anchors to the nearest open/high/low/close (Ctrl inverts it while drawing). */
  magnet: boolean;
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
}

const DEFAULT_GROUP_TOOL = Object.fromEntries(GROUPS.map((g) => [g.id, TOOLS.find((t) => t.group === g.id)!.id])) as Record<GroupId, DrawingType>;
const DEFAULT_PREFS: Prefs = { magnet: false, sizing: null, groupTool: DEFAULT_GROUP_TOOL };
const INITIAL: DrawingsState = { ready: false, dropped: 0, present: {}, past: [], future: [], tool: "cursor", prefs: DEFAULT_PREFS };

let state = INITIAL;
const listeners = new Set<() => void>();
let installed = false;

function set(next: DrawingsState) {
  state = next;
  listeners.forEach((fn) => fn());
}

function readPrefs(): Prefs {
  const raw = loadJson<Partial<Prefs>>(PREFS_KEY, {});
  const groupTool = { ...DEFAULT_GROUP_TOOL };
  for (const g of GROUPS) {
    const id = raw.groupTool?.[g.id];
    if (id && TOOLS.some((t) => t.id === id && t.group === g.id)) groupTool[g.id] = id;
  }
  return { magnet: raw.magnet === true, sizing: normalizeSizing(raw.sizing), groupTool };
}

function readDrawings() {
  return normalizeMap(loadJson<unknown>(DRAWINGS_KEY, {}));
}

function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const { map, dropped } = readDrawings();
  set({ ...state, ready: true, dropped, present: map, prefs: readPrefs() });
  // Another device won: take its drawings and forget local undo history (it no longer applies).
  onRemoteStateApplied((keys) => {
    if (keys.includes(DRAWINGS_KEY)) {
      const { map, dropped } = readDrawings();
      set({ ...state, dropped, present: map, past: [], future: [] });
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
  const present = compactMap({ ...state.present, [symbol]: list });
  setPresent(present, { past: [...state.past, state.present].slice(-UNDO_LIMIT), future: [] });
}

export function updateDrawing(symbol: string, id: string, patch: Partial<Drawing>) {
  commitDrawings(
    symbol,
    drawingsFor(symbol).map((d) => (d.id === id ? { ...d, ...patch } : d)),
  );
}

export function removeDrawing(symbol: string, id: string) {
  commitDrawings(
    symbol,
    drawingsFor(symbol).filter((d) => d.id !== id),
  );
}

/** Adds an unlocked, visible copy of `d` at `points` and returns it. */
export function cloneDrawing(symbol: string, d: Drawing, points: Drawing["points"]): Drawing {
  const { locked: _locked, hidden: _hidden, ...rest } = d;
  const copy: Drawing = { ...rest, id: uid(), points };
  commitDrawings(symbol, [...drawingsFor(symbol), copy]);
  return copy;
}

export function undo() {
  if (state.past.length === 0) return;
  setPresent(state.past[state.past.length - 1], { past: state.past.slice(0, -1), future: [state.present, ...state.future] });
}

export function redo() {
  if (state.future.length === 0) return;
  setPresent(state.future[0], { past: [...state.past, state.present], future: state.future.slice(1) });
}

export function setTool(tool: Tool) {
  if (tool === state.tool) return;
  if (tool !== "cursor" && tool !== "alert") {
    const group = toolDef(tool).group;
    if (state.prefs.groupTool[group] !== tool) {
      setPrefs({ groupTool: { ...state.prefs.groupTool, [group]: tool } });
    }
  }
  set({ ...state, tool });
}

export function setPrefs(patch: Partial<Prefs>) {
  const prefs = { ...state.prefs, ...patch };
  set({ ...state, prefs });
  saveJson(PREFS_KEY, prefs);
}
