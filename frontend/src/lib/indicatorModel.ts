import { defaultParams, indicatorDef, indicatorTitle, sanitizeParam, type IndicatorDef, type Params } from "./indicatorCatalog";
import { COLORS, INDICATOR_SWATCHES } from "./indicatorPalette";

/**
 * Indicators on a chart are a list of instances: any number of the same type,
 * each with its own parameters and style. Stored per chart cell in
 * `tradeview:v1` (ChartConfig.indicators).
 */

export type LineWidth = 1 | 2 | 3 | 4;

/**
 * Where an instance draws: "main" = the price pane, "own" = a pane of its
 * own, "with:<id>" = the pane of another instance. Omitted = the indicator's
 * default (price pane for overlays, own pane for oscillators).
 */
export type PaneChoice = "main" | "own" | `with:${string}`;

export type LineStyleName = "solid" | "dashed" | "dotted";
/** How one output is drawn. "step" is a stepped line; "dots" draws points only. */
export type PlotKind = "line" | "step" | "histogram" | "dots";

/** Appearance overrides for one output of an instance (keyed by Output.key); omitted fields keep the indicator's look. */
export interface OutputStyle {
  visible?: boolean;
  color?: string;
  /** 0.1 to 1. */
  opacity?: number;
  lineStyle?: LineStyleName;
  plot?: PlotKind;
}

export interface IndicatorInstance {
  id: string;
  type: string;
  params: Params;
  color: string;
  lineWidth: LineWidth;
  visible: boolean;
  pane?: PaneChoice;
  /** Per-output appearance overrides. */
  outputs?: Record<string, OutputStyle>;
  /**
   * Height weight of the lower pane this instance owns (the instance a pane is keyed by, see
   * resolvePanes); the price pane weighs PRICE_PANE_STRETCH. Saved when a pane separator is dragged.
   */
  paneStretch?: number;
  /** The lower pane this instance owns is collapsed to its header strip. */
  paneCollapsed?: boolean;
}

export const LINE_WIDTHS: readonly LineWidth[] = [1, 2, 3, 4];
export const LINE_STYLES: readonly LineStyleName[] = ["solid", "dashed", "dotted"];
export const PLOT_KINDS: readonly PlotKind[] = ["line", "step", "histogram", "dots"];

/**
 * There is no limit on indicators per chart (every plan advertises unlimited). From this many
 * on, the picker shows a soft, dismissible performance note; adding still works.
 */
export const INDICATOR_SOFT_LIMIT = 25;
/** Safety ceiling for stored lists only (corrupt or hostile storage), far above any real use. */
export const MAX_STORED_INDICATORS = 200;

/** True when going from `before` to `after` instances reaches the soft performance limit. */
export const crossesSoftLimit = (before: number, after: number) => before < INDICATOR_SOFT_LIMIT && after >= INDICATOR_SOFT_LIMIT;

const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i;

export const newInstanceId = () => `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * Default color for a new instance: the indicator's own color, unless another instance of the
 * same type already uses it; then the first palette color no instance of that type uses
 * (preferring one no instance on the chart uses at all).
 */
export function pickInstanceColor(def: IndicatorDef, existing: readonly IndicatorInstance[]): string {
  const sameType = new Set(existing.filter((i) => i.type === def.type).map((i) => i.color.toLowerCase()));
  if (!sameType.has(def.color.toLowerCase())) return def.color;
  const used = new Set(existing.map((i) => i.color.toLowerCase()));
  const free = INDICATOR_SWATCHES.filter((c) => !sameType.has(c.toLowerCase()));
  return free.find((c) => !used.has(c.toLowerCase())) ?? free[0] ?? def.color;
}

/** A fresh instance with default parameters (or `params` overrides), colored apart from `existing` instances of its type. */
export function createInstance(type: string, params: Params = {}, existing: readonly IndicatorInstance[] = []): IndicatorInstance {
  const def = indicatorDef(type);
  if (!def) throw new Error(`Unknown indicator "${type}"`);
  return {
    id: newInstanceId(),
    type,
    params: sanitizeParams(def, { ...defaultParams(def), ...params }),
    color: pickInstanceColor(def, existing),
    lineWidth: def.placement === "overlay" ? 2 : 1,
    visible: true,
  };
}

function sanitizeParams(def: IndicatorDef, raw: unknown): Params {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(def.params.map((p) => [p.key, sanitizeParam(p, obj[p.key] ?? p.default)]));
}

const OUTPUT_KEY_RE = /^[\w-]{1,24}$/;
const MAX_OUTPUT_STYLES = 16;

/** Validates stored per-output styles; undefined when nothing usable is left. */
export function sanitizeOutputStyles(raw: unknown): Record<string, OutputStyle> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, OutputStyle> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_OUTPUT_STYLES)) {
    if (!OUTPUT_KEY_RE.test(key) || !value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    const style: OutputStyle = {};
    if (typeof v.visible === "boolean") style.visible = v.visible;
    if (typeof v.color === "string" && COLOR_RE.test(v.color)) style.color = v.color;
    const opacity = Number(v.opacity);
    if (v.opacity != null && Number.isFinite(opacity)) style.opacity = Math.min(1, Math.max(0.1, Math.round(opacity * 100) / 100));
    if ((LINE_STYLES as readonly unknown[]).includes(v.lineStyle)) style.lineStyle = v.lineStyle as LineStyleName;
    if ((PLOT_KINDS as readonly unknown[]).includes(v.plot)) style.plot = v.plot as PlotKind;
    if (Object.keys(style).length) out[key] = style;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Weight of the price pane; lower panes default to 1. */
export const PRICE_PANE_STRETCH = 3;
const MIN_STRETCH = 0.1;
const MAX_STRETCH = 30;

/** A stored pane weight, clamped and rounded; undefined when unusable. */
export function sanitizeStretch(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(Math.min(MAX_STRETCH, Math.max(MIN_STRETCH, n)) * 1000) / 1000;
}

const isPane = (v: unknown): v is PaneChoice => v === "main" || v === "own" || (typeof v === "string" && /^with:[\w-]{1,40}$/.test(v));

/** Validates one stored instance; null when it can't be used (unknown type, wrong shape). */
export function sanitizeInstance(raw: unknown): IndicatorInstance | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const def = typeof r.type === "string" ? indicatorDef(r.type) : undefined;
  if (!def) return null;
  const width = Number(r.lineWidth);
  const outputs = sanitizeOutputStyles(r.outputs);
  const stretch = sanitizeStretch(r.paneStretch);
  return {
    id: typeof r.id === "string" && /^[\w-]{1,40}$/.test(r.id) ? r.id : newInstanceId(),
    type: def.type,
    params: sanitizeParams(def, r.params),
    color: typeof r.color === "string" && COLOR_RE.test(r.color) ? r.color : def.color,
    lineWidth: (LINE_WIDTHS as number[]).includes(width) ? (width as LineWidth) : 2,
    visible: r.visible !== false,
    ...(isPane(r.pane) ? { pane: r.pane } : {}),
    ...(outputs ? { outputs } : {}),
    ...(stretch != null ? { paneStretch: stretch } : {}),
    ...(r.paneCollapsed === true ? { paneCollapsed: true } : {}),
  };
}

/** Validates a stored list: drops bad entries, de-duplicates ids, applies the (very high) storage ceiling. */
export function sanitizeInstances(raw: unknown): IndicatorInstance[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: IndicatorInstance[] = [];
  for (const item of raw) {
    const inst = sanitizeInstance(item);
    if (!inst) continue;
    if (seen.has(inst.id)) inst.id = newInstanceId();
    seen.add(inst.id);
    out.push(inst);
    if (out.length >= MAX_STORED_INDICATORS) break;
  }
  return out.map((i) => (i.pane?.startsWith("with:") && !seen.has(i.pane.slice(5)) ? { ...i, pane: undefined } : i));
}

export const DEFAULT_INDICATORS: readonly IndicatorInstance[] = [
  { id: "sma", type: "sma", params: { period: 20, source: "close" }, color: COLORS.sma, lineWidth: 2, visible: true },
  { id: "ema", type: "ema", params: { period: 50, source: "close" }, color: COLORS.ema, lineWidth: 2, visible: true },
  { id: "rsi", type: "rsi", params: { period: 14, source: "close" }, color: COLORS.rsi, lineWidth: 1, visible: true },
];

/** Version-1 settings: one fixed slot per indicator type. */
type LegacySettings = Partial<Record<"sma" | "ema" | "bb" | "vwap" | "rsi" | "stochRsi" | "macd" | "atr", Record<string, unknown>>>;

const LEGACY_TYPES: Record<keyof LegacySettings, { type: string; params: (s: Record<string, unknown>) => Record<string, unknown> }> = {
  sma: { type: "sma", params: (s) => ({ period: s.period }) },
  ema: { type: "ema", params: (s) => ({ period: s.period }) },
  bb: { type: "bb", params: (s) => ({ period: s.period, mult: s.mult }) },
  vwap: { type: "vwap", params: () => ({}) },
  rsi: { type: "rsi", params: (s) => ({ period: s.period }) },
  stochRsi: { type: "stochRsi", params: (s) => ({ rsiPeriod: s.rsiPeriod, stochPeriod: s.stochPeriod, k: s.k, d: s.d }) },
  macd: { type: "macd", params: (s) => ({ fast: s.fast, slow: s.slow, signal: s.signal }) },
  atr: { type: "atr", params: (s) => ({ period: s.period }) },
};

/**
 * Reads a chart's saved indicators in any format: the current instance list,
 * the version-1 settings object (enabled slots become instances, keeping
 * their parameters), or nothing (defaults).
 */
export function migrateIndicators(raw: unknown): IndicatorInstance[] {
  if (raw == null) return DEFAULT_INDICATORS.map((i) => ({ ...i }));
  if (Array.isArray(raw)) return sanitizeInstances(raw);
  if (typeof raw !== "object") return DEFAULT_INDICATORS.map((i) => ({ ...i }));
  const legacy = raw as LegacySettings;
  const list: unknown[] = [];
  for (const key of Object.keys(LEGACY_TYPES) as (keyof LegacySettings)[]) {
    const slot = legacy[key];
    if (!slot || slot.enabled !== true) continue;
    const { type, params } = LEGACY_TYPES[key];
    const def = indicatorDef(type)!;
    list.push({ id: key, type, params: params(slot), color: def.color, lineWidth: def.placement === "overlay" ? 2 : 1, visible: true });
  }
  return sanitizeInstances(list);
}

const cloneOutputs = (o: Record<string, OutputStyle>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { ...v }]));

/** Copies a list with new ids (applying a template), keeping "with:" pane links pointing at the copies. */
export function cloneInstances(list: readonly IndicatorInstance[]): IndicatorInstance[] {
  const ids = new Map(list.map((i) => [i.id, newInstanceId()]));
  return list.map((i) => {
    const pane = i.pane?.startsWith("with:") ? (ids.has(i.pane.slice(5)) ? (`with:${ids.get(i.pane.slice(5))}` as const) : undefined) : i.pane;
    return { ...i, id: ids.get(i.id)!, params: { ...i.params }, pane, ...(i.outputs ? { outputs: cloneOutputs(i.outputs) } : {}) };
  });
}

/** Inserts an identical copy (new id) right after the instance; a copy of a pane link keeps sharing that pane. */
export function duplicateInstance(list: readonly IndicatorInstance[], id: string): IndicatorInstance[] {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return [...list];
  const src = list[i];
  const copy: IndicatorInstance = { ...src, id: newInstanceId(), params: { ...src.params }, ...(src.outputs ? { outputs: cloneOutputs(src.outputs) } : {}) };
  return [...list.slice(0, i + 1), copy, ...list.slice(i + 1)];
}

/** Moves an instance one step in layer order (-1 = back, 1 = front); an impossible move returns the list unchanged. */
export function moveInstance(list: readonly IndicatorInstance[], id: string, by: -1 | 1): IndicatorInstance[] {
  const i = list.findIndex((x) => x.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= list.length) return [...list];
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** Puts an instance back to an earlier snapshot (a cancelled edit); an instance removed meanwhile stays removed. */
export function restoreInstance(list: readonly IndicatorInstance[], snapshot: IndicatorInstance): IndicatorInstance[] {
  return list.map((i) => (i.id === snapshot.id ? snapshot : i));
}

/**
 * Undoes a settings session: the edited instance goes back to its snapshot and every instance
 * returns to its slot in `before` (so a pane reorder made from the settings is undone too).
 * Instances removed meanwhile stay removed; ones added meanwhile keep their place at the end.
 */
export function restoreEditSession(list: readonly IndicatorInstance[], before: readonly IndicatorInstance[], snapshot: IndicatorInstance): IndicatorInstance[] {
  const now = new Map(list.map((i) => [i.id, i]));
  const was = new Set(before.map((i) => i.id));
  const kept = before.filter((i) => now.has(i.id)).map((i) => (i.id === snapshot.id ? snapshot : now.get(i.id)!));
  return [...kept, ...list.filter((i) => !was.has(i.id))];
}

/** Removes an instance and unlinks any instance that shared its pane. */
export function removeInstance(list: readonly IndicatorInstance[], id: string): IndicatorInstance[] {
  return list.filter((i) => i.id !== id).map((i) => (i.pane === `with:${id}` ? { ...i, pane: undefined } : i));
}

export function updateInstance(list: readonly IndicatorInstance[], id: string, patch: Partial<Omit<IndicatorInstance, "id" | "type">>): IndicatorInstance[] {
  return list.map((i) => (i.id === id ? { ...i, ...patch } : i));
}

/** Merges a style patch into one output's overrides, dropping the entry when it ends up empty. */
export function withOutputStyle(inst: IndicatorInstance, key: string, patch: OutputStyle): Record<string, OutputStyle> | undefined {
  const next = { ...(inst.outputs ?? {}), [key]: { ...(inst.outputs?.[key] ?? {}), ...patch } };
  for (const k of Object.keys(next[key]) as (keyof OutputStyle)[]) if (next[key][k] === undefined) delete next[key][k];
  if (Object.keys(next[key]).length === 0) delete next[key];
  return Object.keys(next).length ? next : undefined;
}

/**
 * Display label per instance: the auto title from its parameters ("EMA 50"), with " #2", " #3"
 * added when several instances would otherwise read the same.
 */
export function instanceLabels(list: readonly IndicatorInstance[]): Map<string, string> {
  const titles = list.map((i) => {
    const def = indicatorDef(i.type);
    return def ? indicatorTitle(def, i.params) : i.type;
  });
  const totals = new Map<string, number>();
  titles.forEach((t) => totals.set(t, (totals.get(t) ?? 0) + 1));
  const seen = new Map<string, number>();
  return new Map(
    list.map((inst, k) => {
      const t = titles[k];
      const n = (seen.get(t) ?? 0) + 1;
      seen.set(t, n);
      return [inst.id, (totals.get(t) ?? 0) > 1 && n > 1 ? `${t} #${n}` : t];
    }),
  );
}

/**
 * The pane group of every visible, series-drawn instance: "main" or a group
 * key shared by instances drawn in the same lower pane (in list order).
 */
export function resolvePanes(list: readonly IndicatorInstance[]): Map<string, string> {
  const drawn = list.filter((i) => i.visible && !indicatorDef(i.type)?.custom && indicatorDef(i.type));
  const groups = new Map<string, string>();
  const linked: IndicatorInstance[] = [];
  for (const inst of drawn) {
    const overlay = indicatorDef(inst.type)!.placement === "overlay";
    const pane = inst.pane ?? (overlay ? "main" : "own");
    if (pane.startsWith("with:")) linked.push(inst);
    else groups.set(inst.id, pane === "main" ? "main" : inst.id);
  }
  // Links resolve after every standalone instance has a pane; a link to a
  // hidden, missing or price-pane instance falls back to a pane of its own.
  for (const inst of linked) {
    const target = groups.get(inst.pane!.slice(5));
    groups.set(inst.id, target && target !== "main" ? target : inst.id);
  }
  // Keep list order (Map insertion order decides pane order).
  return new Map(drawn.map((i) => [i.id, groups.get(i.id)!]));
}

// --- Lower panes: order, height, collapse ------------------------------------------------

/** One lower pane: its group key (the owning instance id, see resolvePanes) and the instances drawn in it. */
export interface PaneGroup {
  group: string;
  ids: string[];
}

/** The lower panes of a list, top to bottom (the price pane is not included). */
export function paneGroups(list: readonly IndicatorInstance[]): PaneGroup[] {
  const out = new Map<string, string[]>();
  for (const [id, group] of resolvePanes(list)) {
    if (group === "main") continue;
    const ids = out.get(group) ?? [];
    ids.push(id);
    out.set(group, ids);
  }
  return [...out].map(([group, ids]) => ({ group, ids }));
}

/**
 * Moves a lower pane one step up (-1) or down (1). Pane order is the order in which panes first
 * appear in the list, so the instances of the two swapped panes trade list slots; every other
 * instance (price-pane overlays, hidden ones) keeps its place. An impossible move returns a copy.
 */
export function movePane(list: readonly IndicatorInstance[], group: string, by: -1 | 1): IndicatorInstance[] {
  const groups = paneGroups(list);
  const i = groups.findIndex((g) => g.group === group);
  const j = i + by;
  if (i < 0 || j < 0 || j >= groups.length) return [...list];
  const order = [...groups];
  [order[i], order[j]] = [order[j], order[i]];
  const inPane = new Set(groups.flatMap((g) => g.ids));
  const byId = new Map(list.map((x) => [x.id, x]));
  const queue = order.flatMap((g) => g.ids.map((id) => byId.get(id)!));
  return list.map((x) => (inPane.has(x.id) ? queue.shift()! : x));
}

/** Removes every instance drawn in a lower pane (the pane's delete button). */
export function removePane(list: readonly IndicatorInstance[], group: string): IndicatorInstance[] {
  const ids = paneGroups(list).find((g) => g.group === group)?.ids ?? [];
  return ids.reduce<IndicatorInstance[]>((acc, id) => removeInstance(acc, id), [...list]);
}

/** Sets or clears a pane's collapsed flag (kept on the owning instance). */
export const setPaneCollapsed = (list: readonly IndicatorInstance[], group: string, collapsed: boolean) =>
  list.map((i) => (i.id === group ? { ...i, paneCollapsed: collapsed || undefined } : i));

/** Height of a collapsed (or, while another pane is maximized, squeezed) pane: room for its header. */
export const COLLAPSED_PANE_PX = 26;

/**
 * Stretch factors for the price pane and each lower pane. Collapsed panes, and every pane but the
 * maximized one, get a weight that makes them about COLLAPSED_PANE_PX tall in `height` px.
 */
export function paneLayout(
  list: readonly IndicatorInstance[],
  groups: readonly string[],
  maximized: string | null,
  height: number,
): { main: number; panes: number[] } {
  const byId = new Map(list.map((i) => [i.id, i]));
  const max = maximized === "main" || (maximized != null && groups.includes(maximized)) ? maximized : null;
  const squeezed = (g: string) => (max ? g !== max : g !== "main" && byId.get(g)?.paneCollapsed === true);
  const weight = (g: string) => (g === "main" ? PRICE_PANE_STRETCH : (byId.get(g)?.paneStretch ?? 1));
  const all = ["main", ...groups];
  const open = all.filter((g) => !squeezed(g));
  // Everything squeezed (all lower panes collapsed and the price pane is never collapsed): no-op guard.
  const openSum = open.reduce((s, g) => s + weight(g), 0) || 1;
  const n = all.length - open.length;
  const room = height - n * COLLAPSED_PANE_PX;
  const small = room > COLLAPSED_PANE_PX ? (COLLAPSED_PANE_PX * openSum) / room : openSum * 0.05;
  const factor = (g: string) => (squeezed(g) ? small : weight(g));
  return { main: factor("main"), panes: groups.map(factor) };
}

/**
 * Pane weights read back from the chart after a separator drag, as patches for the owning
 * instances (normalized so the price pane weighs PRICE_PANE_STRETCH). Collapsed panes are skipped,
 * and unchanged weights (within 2%) give no patch. Returns the same list when nothing changed.
 */
export function withPaneStretches(list: readonly IndicatorInstance[], groups: readonly string[], factors: { main: number; panes: number[] }): readonly IndicatorInstance[] {
  if (!(factors.main > 0)) return list;
  const next = new Map<string, number>();
  groups.forEach((g, k) => {
    const inst = list.find((i) => i.id === g);
    const f = factors.panes[k];
    if (!inst || inst.paneCollapsed || !(f > 0)) return;
    const stretch = sanitizeStretch((f / factors.main) * PRICE_PANE_STRETCH);
    const old = inst.paneStretch ?? 1;
    if (stretch != null && Math.abs(stretch - old) / old > 0.02) next.set(g, stretch);
  });
  if (next.size === 0) return list;
  return list.map((i) => (next.has(i.id) ? { ...i, paneStretch: next.get(i.id) } : i));
}

// --- Legend room ----------------------------------------------------------------------------

/** Room above the highest candle, as a share of the price pane, when no legend needs more. */
export const DEFAULT_TOP_MARGIN = 0.08;
/** The legend never claims more than this share of the price pane (with many indicators, rows may then cover bars). */
export const MAX_TOP_MARGIN = 0.3;

/**
 * Top scale margin of the price pane that keeps candles below the legend stack (OHLC row and
 * indicator rows) whose bottom edge sits `legendBottom` px into a `paneHeight` px pane.
 */
export function legendTopMargin(legendBottom: number, paneHeight: number): number {
  if (!(paneHeight > 0)) return DEFAULT_TOP_MARGIN;
  const share = (legendBottom + 6) / paneHeight;
  return Math.round(Math.min(MAX_TOP_MARGIN, Math.max(DEFAULT_TOP_MARGIN, share)) * 1000) / 1000;
}
