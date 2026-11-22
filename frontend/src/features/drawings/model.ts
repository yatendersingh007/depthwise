/** Drawing data model. Pure (no DOM), so it is shared by the store, the canvas layer and tests. */
import { TIMEFRAMES, type Interval } from "@/lib/types";

/** A chart location: bar open time (unix seconds, may fall between bars) and price. */
export interface Anchor {
  time: number;
  price: number;
}

export const DRAWING_TYPES = [
  // Lines
  "trend",
  "ray",
  "extended",
  "info",
  "arrow",
  "hline",
  "hray",
  "vline",
  "cross",
  // Channels and forks
  "channel",
  "pitchfork",
  // Fib levels and fans
  "fib",
  "fibExt",
  "fibChannel",
  "fibTime",
  "gannFan",
  // Shapes and freehand
  "rect",
  "ellipse",
  "triangle",
  "path",
  "brush",
  "highlighter",
  // Annotations
  "text",
  "callout",
  "priceLabel",
  "note",
  "stamp",
  // Ranges and the trade planner (long and short sides)
  "priceRange",
  "dateRange",
  "measure",
  "long",
  "short",
] as const;

export type DrawingType = (typeof DRAWING_TYPES)[number];

export type LineDash = "solid" | "dashed" | "dotted";

/**
 * One drawing. Every tool stores its geometry as `points` (see tools.ts for
 * what each point means), so moving, cloning, snapping and undo are generic.
 * Style fields are optional; unset ones fall back to the tool's defaults.
 */
export interface Drawing {
  id: string;
  type: DrawingType;
  points: Anchor[];
  /** A data-palette token ("data-1".."data-8", follows the theme) or a hex color from older saves. */
  color?: string;
  /** Line width in px (text tools: size step 1–4). */
  width?: number;
  dash?: LineDash;
  /** Fill opacity 0–1 for shapes and channels. */
  fill?: number;
  /** Text of text tools, the emoji or word of a stamp, or an optional label on lines and shapes. */
  text?: string;
  /** The name it goes by in the object tree (set by renaming it); the tool's name when unset. */
  name?: string;
  /** Position tools: quantity used for the P&L figures (ignored while `sizing` is set). */
  qty?: number;
  /** Position tools: size the quantity from account and risk instead of a fixed qty. */
  sizing?: PositionSizing;
  /** Position tools: trading fee in % of the traded value, charged on entry and again on exit. */
  fee?: number;
  /** Position tools: decimals a risk-sized quantity is rounded down to (the exchange's lot step). */
  qtyDecimals?: number;
  /** Timeframes it shows on; unset means every timeframe. */
  intervals?: Interval[];
  locked?: boolean;
  hidden?: boolean;
  /** Who made it: "ai" for drawings applied from an AI analyst proposal (tagged in the object list). */
  source?: "ai";
  /** Made during a Rewind: the replay cursor's bar time then (see replayCut.ts). It shows from that time on. */
  replayAt?: number;
}

/** Risk-based sizing of a trade planner: risk is a % of the account or a fixed amount. */
export interface PositionSizing {
  account: number;
  risk: number;
  mode: "pct" | "amount";
}

/** Drawings per symbol, the shape persisted under `tradeview:drawings`. */
export type DrawingMap = Record<string, Drawing[]>;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isAnchor = (v: unknown): v is Anchor => isObj(v) && isNum(v.time) && isNum(v.price);
const isType = (v: unknown): v is DrawingType => typeof v === "string" && (DRAWING_TYPES as readonly string[]).includes(v);
const DASHES: readonly LineDash[] = ["solid", "dashed", "dotted"];

/** Validates stored sizing; null when unusable. */
export function normalizeSizing(raw: unknown): PositionSizing | null {
  if (!isObj(raw) || !isNum(raw.account) || !isNum(raw.risk) || raw.account <= 0 || raw.risk <= 0) return null;
  const mode = raw.mode === "amount" ? "amount" : "pct";
  if (mode === "pct" && raw.risk > 100) return null;
  return { account: raw.account, risk: raw.risk, mode };
}

/** Longest name a drawing can be given in the object tree. */
export const MAX_NAME = 60;

/** Highest fee a planner accepts, in % per fill. */
export const MAX_FEE = 5;

/** Fee in % per fill (0 < fee ≤ 5); null when unset, zero or unusable. */
export function normalizeFee(raw: unknown): number | null {
  return isNum(raw) && raw > 0 && raw <= MAX_FEE ? raw : null;
}

/** Quantity decimals, a whole number from 0 to 8; null when unusable. */
export function normalizeQtyDecimals(raw: unknown): number | null {
  return isNum(raw) && Number.isInteger(raw) && raw >= 0 && raw <= 8 ? raw : null;
}

/** Every timeframe the app offers, shortest first. */
export const ALL_INTERVALS: readonly Interval[] = TIMEFRAMES.map((t) => t.value);

/**
 * Timeframes a drawing shows on, in app order and without repeats. Null (show everywhere) when
 * the list is missing, unreadable or names every timeframe; an empty list is kept (hidden on all).
 */
export function normalizeIntervals(raw: unknown): Interval[] | null {
  if (!Array.isArray(raw)) return null;
  const set = new Set(raw.filter((v): v is Interval => typeof v === "string" && (ALL_INTERVALS as readonly string[]).includes(v)));
  if (set.size === ALL_INTERVALS.length) return null;
  return ALL_INTERVALS.filter((i) => set.has(i));
}

/** The style fields of a stored preset or tool default, validated like a drawing's own. */
export function normalizeStyleFields(raw: unknown): Partial<Pick<Drawing, "color" | "width" | "dash" | "fill">> {
  const out: Partial<Pick<Drawing, "color" | "width" | "dash" | "fill">> = {};
  if (!isObj(raw)) return out;
  if (typeof raw.color === "string" && /^(#[0-9a-f]{6}|data-[1-8])$/i.test(raw.color)) out.color = raw.color.startsWith("#") ? raw.color : raw.color.toLowerCase();
  if (isNum(raw.width)) out.width = Math.min(8, Math.max(1, raw.width));
  if (DASHES.includes(raw.dash as LineDash)) out.dash = raw.dash as LineDash;
  if (isNum(raw.fill)) out.fill = Math.min(1, Math.max(0, raw.fill));
  return out;
}

/** True when the drawing shows on charts of `interval` (see Drawing.intervals). */
export const shownOnInterval = (d: Pick<Drawing, "intervals">, interval: Interval) => !d.intervals || d.intervals.includes(interval);

/** Converts the v1 shapes ({a, b}, {price}, channel {offset}) to points. */
function legacyPoints(r: Record<string, unknown>): Anchor[] | null {
  if (r.type === "hline") return isNum(r.price) ? [{ time: 0, price: r.price }] : null;
  if (r.type === "text") return isAnchor(r.a) ? [r.a] : null;
  if (!isAnchor(r.a) || !isAnchor(r.b)) return null;
  if (r.type === "channel") return [r.a, r.b, { time: r.a.time, price: r.a.price + (isNum(r.offset) ? r.offset : 0) }];
  return [r.a, r.b];
}

/** Validates one stored drawing (current or v1 format); null if unusable. */
export function normalizeDrawing(raw: unknown): Drawing | null {
  if (!isObj(raw) || typeof raw.id !== "string" || !isType(raw.type)) return null;
  const points = Array.isArray(raw.points) ? (raw.points.every(isAnchor) ? (raw.points as Anchor[]) : null) : legacyPoints(raw);
  if (!points || points.length === 0) return null;
  const d: Drawing = { id: raw.id, type: raw.type, points: points.map((p) => ({ time: p.time, price: p.price })) };
  // A data-palette token ("data-3", follows the theme) or a legacy hex color.
  if (typeof raw.color === "string" && /^(#[0-9a-f]{6}|data-[1-8])$/i.test(raw.color)) d.color = raw.color.startsWith("#") ? raw.color : raw.color.toLowerCase();
  if (isNum(raw.width)) d.width = Math.min(8, Math.max(1, raw.width));
  if (DASHES.includes(raw.dash as LineDash)) d.dash = raw.dash as LineDash;
  if (isNum(raw.fill)) d.fill = Math.min(1, Math.max(0, raw.fill));
  if (typeof raw.text === "string") d.text = raw.text.slice(0, 500);
  if (typeof raw.name === "string" && raw.name.trim()) d.name = raw.name.trim().slice(0, MAX_NAME);
  if (isNum(raw.qty) && raw.qty > 0) d.qty = raw.qty;
  const sizing = normalizeSizing(raw.sizing);
  if (sizing) d.sizing = sizing;
  const fee = normalizeFee(raw.fee);
  if (fee) d.fee = fee;
  const decimals = normalizeQtyDecimals(raw.qtyDecimals);
  if (decimals != null) d.qtyDecimals = decimals;
  const intervals = normalizeIntervals(raw.intervals);
  if (intervals) d.intervals = intervals;
  if (raw.locked === true) d.locked = true;
  if (raw.hidden === true) d.hidden = true;
  if (raw.source === "ai") d.source = "ai";
  if (isNum(raw.replayAt)) d.replayAt = raw.replayAt;
  return d;
}

/** Parses the persisted map, dropping anything unreadable; `dropped` counts what was lost. */
export function normalizeMap(raw: unknown): { map: DrawingMap; dropped: number } {
  const map: DrawingMap = {};
  let dropped = 0;
  if (!isObj(raw)) return { map, dropped: raw == null ? 0 : 1 };
  for (const [symbol, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) {
      dropped++;
      continue;
    }
    const out: Drawing[] = [];
    for (const item of list) {
      const d = normalizeDrawing(item);
      if (d) out.push(d);
      else dropped++;
    }
    if (out.length) map[symbol] = out;
  }
  return { map, dropped };
}
