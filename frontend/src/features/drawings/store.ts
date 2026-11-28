import { useSyncExternalStore } from "react";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { uid } from "@/lib/drawings";
import { loadJson, saveJson } from "@/lib/storage";
import { DRAWINGS_UI_KEY } from "@/lib/storageKeys";
import { DEFAULT_QTY_DECIMALS } from "./geometry";
import {
  DRAWING_TYPES,
  MAX_NAME,
  normalizeFee,
  normalizeIntervals,
  normalizeMap,
  normalizeQtyDecimals,
  normalizeSizing,
  normalizeStyleFields,
  type Drawing,
  type DrawingMap,
  type DrawingType,
  type PositionSizing,
} from "./model";
import { normalizeKeymap, type Keymap } from "./shortcuts";
import {
  DEFAULT_STAMP,
  GROUPS,
  TOOLS,
  isCursorStyle,
  isDrawingTool,
  isKnownStamp,
  isPlanner,
  patchFor,
  toolDef,
  type CursorStyle,
  type GroupId,
  type StylePatch,
  type Tool,
} from "./tools";
import type { Interval } from "@/lib/types";

/**
 * App-wide drawing state: drawings per symbol with undo/redo, the armed tool
 * and rail preferences. Canvas-wide hide/lock live in lib/canvasModes. A tiny external store so the rail, every chart cell
 * and the sidebar panel share it without touching page.tsx. Both keys are
 * `tradeview:*`, so cloud sync mirrors them automatically.
 */

export const DRAWINGS_KEY = "tradeview:drawings";
export const PREFS_KEY = DRAWINGS_UI_KEY;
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
  /** How the pointer looks over the chart with the cursor tool. */
  cursor: CursorStyle;
  /** Starred tools, in the order they sit on the Quick bar. */
  favorites: DrawingType[];
  /** Where the Quick bar sits, as fractions of the chart cell (left and top edges); null = top centre. */
  quickBar: { x: number; y: number } | null;
  /** The Quick bar is put away (favorites are kept). */
  quickBarHidden: boolean;
  /** Tools used last, newest first (at most RECENT_LIMIT). */
  recent: DrawingType[];
  /** The emoji or sticker word the stamp tool places next. */
  stamp: string;
  /** The style a tool's new drawings start with (saved from the style bar); unset fields keep the tool's look. */
  toolStyles: Partial<Record<DrawingType, StylePatch>>;
  /** Named looks saved per tool, applied from the style bar. */
  presets: Partial<Record<DrawingType, StylePreset[]>>;
  /** Trading fee new trade planners start with, in % per fill (0 = none). */
  plannerFee: number;
  /** Decimals new trade planners round a risk-sized quantity down to. */
  qtyDecimals: number;
}

/** A named look for one tool. */
export interface StylePreset {
  id: string;
  name: string;
  style: StylePatch;
}

/** How many tools the Recent list keeps. */
export const RECENT_LIMIT = 5;
/** Presets kept per tool. */
export const PRESET_LIMIT = 12;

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
export const DEFAULT_PREFS: Prefs = {
  snap: "off",
  snapIndicators: false,
  sticky: false,
  plannerSide: "long",
  keymap: {},
  sizing: null,
  groupTool: DEFAULT_GROUP_TOOL,
  cursor: "cross",
  favorites: [],
  quickBar: null,
  quickBarHidden: false,
  recent: [],
  stamp: DEFAULT_STAMP,
  toolStyles: {},
  presets: {},
  plannerFee: 0,
  qtyDecimals: DEFAULT_QTY_DECIMALS,
};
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
    cursor: isCursorStyle(raw.cursor) ? raw.cursor : "cross",
    favorites: railTools(raw.favorites),
    quickBar: normalizeSpot(raw.quickBar),
    quickBarHidden: raw.quickBarHidden === true,
    recent: railTools(raw.recent).slice(0, RECENT_LIMIT),
    stamp: typeof raw.stamp === "string" && isKnownStamp(raw.stamp) ? raw.stamp : DEFAULT_STAMP,
    toolStyles: normalizeToolStyles(raw.toolStyles),
    presets: normalizePresets(raw.presets),
    plannerFee: normalizeFee(raw.plannerFee) ?? 0,
    qtyDecimals: normalizeQtyDecimals(raw.qtyDecimals) ?? DEFAULT_QTY_DECIMALS,
  };
}

const RAIL_IDS = new Set<string>(TOOLS.filter((t) => !t.hidden).map((t) => t.id));

/** Known rail tools from a stored list, without repeats ("short" reads as the planner, "long"). */
function railTools(raw: unknown): DrawingType[] {
  if (!Array.isArray(raw)) return [];
  const out: DrawingType[] = [];
  for (const v of raw) {
    const id = v === "short" ? "long" : v;
    if (typeof id === "string" && RAIL_IDS.has(id) && !out.includes(id as DrawingType)) out.push(id as DrawingType);
  }
  return out;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function normalizeSpot(raw: unknown): { x: number; y: number } | null {
  const r = raw as { x?: unknown; y?: unknown } | null;
  if (!r || typeof r !== "object" || typeof r.x !== "number" || typeof r.y !== "number" || !Number.isFinite(r.x) || !Number.isFinite(r.y)) return null;
  return { x: clamp01(r.x), y: clamp01(r.y) };
}

const isTypeId = (k: string): k is DrawingType => (DRAWING_TYPES as readonly string[]).includes(k);

function normalizeToolStyles(raw: unknown): Partial<Record<DrawingType, StylePatch>> {
  if (typeof raw !== "object" || raw === null) return {};
  const out: Partial<Record<DrawingType, StylePatch>> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!isTypeId(k)) continue;
    const style = patchFor(k, normalizeStyleFields(v));
    if (Object.keys(style).length) out[k] = style;
  }
  return out;
}

function normalizePresets(raw: unknown): Partial<Record<DrawingType, StylePreset[]>> {
  if (typeof raw !== "object" || raw === null) return {};
  const out: Partial<Record<DrawingType, StylePreset[]>> = {};
  for (const [k, list] of Object.entries(raw)) {
    if (!isTypeId(k) || !Array.isArray(list)) continue;
    const presets: StylePreset[] = [];
    for (const p of list) {
      const r = p as { id?: unknown; name?: unknown; style?: unknown } | null;
      if (!r || typeof r.id !== "string" || typeof r.name !== "string" || !r.name.trim()) continue;
      presets.push({ id: r.id, name: r.name.trim().slice(0, PRESET_NAME_MAX), style: patchFor(k, normalizeStyleFields(r.style)) });
    }
    if (presets.length) out[k] = presets.slice(0, PRESET_LIMIT);
  }
  return out;
}

/** Longest preset name. */
export const PRESET_NAME_MAX = 32;

// --- Pure helpers (tested) ------------------------------------------------------------

/** `id` moved to the front of a recent-tools list, capped at `limit`. */
export function pushRecent(list: readonly DrawingType[], id: DrawingType, limit = RECENT_LIMIT): DrawingType[] {
  return [id, ...list.filter((t) => t !== id)].slice(0, limit);
}

/** `id` added to the end of the list, or taken out when it is there. */
export function toggleIn<T>(list: readonly T[], id: T): T[] {
  return list.includes(id) ? list.filter((t) => t !== id) : [...list, id];
}

/** The list with the item at `from` moved to index `to` (clamped). */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return [...list];
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, item);
  return out;
}

/**
 * A new drawing with the user's defaults filled in: the tool's saved style (fields the drawing
 * leaves unset), the stamp to place, and a new trade planner's fee and quantity decimals.
 */
export function withNewDefaults(d: Drawing, prefs: Pick<Prefs, "toolStyles" | "stamp" | "plannerFee" | "qtyDecimals">): Drawing {
  const out: Drawing = { ...d };
  const style = prefs.toolStyles[d.type];
  if (style) for (const [k, v] of Object.entries(style)) if (out[k as keyof StylePatch] === undefined) Object.assign(out, { [k]: v });
  if (d.type === "stamp" && !d.text) out.text = prefs.stamp;
  if (isPlanner(d.type)) {
    if (prefs.plannerFee > 0 && d.fee === undefined) out.fee = prefs.plannerFee;
    if (prefs.qtyDecimals !== DEFAULT_QTY_DECIMALS && d.qtyDecimals === undefined) out.qtyDecimals = prefs.qtyDecimals;
  }
  return out;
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
  if (remember && isDrawingTool(tool)) {
    // What the group button arms next, and the Recent list (the planner is one tool: "long").
    const id = isPlanner(tool) ? "long" : tool;
    const group = toolDef(id).group;
    const recent = pushRecent(state.prefs.recent, id);
    const patch: Partial<Prefs> = {};
    if (state.prefs.groupTool[group] !== id) patch.groupTool = { ...state.prefs.groupTool, [group]: id };
    if (recent.join() !== state.prefs.recent.join()) patch.recent = recent;
    if (Object.keys(patch).length) setPrefs(patch);
  }
  // Without `remember` (Shift+click measure) it is a one-off that leaves the rail as it was.
  set({ ...state, tool });
}

/** Arms the stamp tool with `glyph` (an emoji or a sticker word), remembered for the next stamp. */
export function armStamp(glyph: string) {
  if (state.prefs.stamp !== glyph) setPrefs({ stamp: glyph });
  if (state.tool !== "stamp") setTool("stamp");
}

// --- Quick bar (starred tools) -------------------------------------------------------------

/** Stars or un-stars a tool; a newly starred tool brings the Quick bar back if it was put away. */
export function toggleFavorite(id: DrawingType) {
  const tool = isPlanner(id) ? "long" : id;
  const favorites = toggleIn(state.prefs.favorites, tool);
  setPrefs({ favorites, ...(favorites.length > state.prefs.favorites.length ? { quickBarHidden: false } : {}) });
}

export const isFavorite = (prefs: Prefs, id: DrawingType) => prefs.favorites.includes(isPlanner(id) ? "long" : id);

/** Moves a starred tool one place along the Quick bar. */
export function moveFavorite(id: DrawingType, by: -1 | 1) {
  const i = state.prefs.favorites.indexOf(id);
  if (i < 0) return;
  setPrefs({ favorites: moveItem(state.prefs.favorites, i, i + by) });
}

// --- Object tree: names and order ------------------------------------------------------------

/** Renames a drawing in the object tree (blank restores the tool's name). One undo step. */
export function renameDrawing(symbol: string, id: string, name: string) {
  const next = name.trim().slice(0, MAX_NAME) || undefined;
  const d = drawingsFor(symbol).find((x) => x.id === id);
  if (!d || d.name === next) return;
  updateDrawing(symbol, id, { name: next });
}

/**
 * Moves a drawing to `index` in the symbol's list (0 = painted first, at the back; the last one
 * sits in front). One undo step; nothing happens when it is already there.
 */
export function moveDrawing(symbol: string, id: string, index: number) {
  const list = drawingsFor(symbol);
  const from = list.findIndex((d) => d.id === id);
  const to = Math.max(0, Math.min(list.length - 1, index));
  if (from < 0 || from === to) return;
  commitDrawings(symbol, moveItem(list, from, to));
}

/** Timeframes a drawing shows on (null = all). One undo step. */
export function setDrawingIntervals(symbol: string, id: string, intervals: readonly Interval[] | null) {
  updateDrawing(symbol, id, { intervals: normalizeIntervals(intervals) ?? undefined });
}

// --- Style presets and tool defaults ------------------------------------------------------------

/** Saves `style` as a named preset of `type` (a preset of the same name is replaced). Returns it. */
export function savePreset(type: DrawingType, name: string, style: StylePatch): StylePreset | null {
  const clean = name.trim().slice(0, PRESET_NAME_MAX);
  if (!clean) return null;
  const list = state.prefs.presets[type] ?? [];
  const same = list.find((p) => p.name.toLowerCase() === clean.toLowerCase());
  const preset: StylePreset = { id: same?.id ?? uid(), name: clean, style: patchFor(type, style) };
  const next = same ? list.map((p) => (p.id === same.id ? preset : p)) : [...list, preset].slice(-PRESET_LIMIT);
  setPrefs({ presets: { ...state.prefs.presets, [type]: next } });
  return preset;
}

export function deletePreset(type: DrawingType, id: string) {
  const list = (state.prefs.presets[type] ?? []).filter((p) => p.id !== id);
  const presets = { ...state.prefs.presets };
  if (list.length) presets[type] = list;
  else delete presets[type];
  setPrefs({ presets });
}

/** Makes `style` the look new drawings of `type` start with; null goes back to the tool's own look. */
export function setToolStyle(type: DrawingType, style: StylePatch | null) {
  const toolStyles = { ...state.prefs.toolStyles };
  const clean = style ? patchFor(type, style) : {};
  if (Object.keys(clean).length) toolStyles[type] = clean;
  else delete toolStyles[type];
  setPrefs({ toolStyles });
}

export function setPrefs(patch: Partial<Prefs>) {
  const prefs = { ...state.prefs, ...patch };
  set({ ...state, prefs });
  saveJson(PREFS_KEY, prefs);
}
