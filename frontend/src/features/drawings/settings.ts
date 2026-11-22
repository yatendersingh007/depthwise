/** Pure helpers behind the drawing settings dialog (SettingsDialog.tsx): anchor fields, UTC time inputs, timeframe presets. */
import { TIMEFRAMES, type Interval } from "@/lib/types";
import { ALL_INTERVALS, type Anchor, type Drawing, type DrawingType } from "./model";
import { drawingsFor } from "./store";
import { drawingName, isPlanner } from "./tools";

/** Overlay id of the drawing settings dialog. */
export const SETTINGS_OVERLAY_ID = "drawing-settings";

/** What the settings dialog opens with. */
export interface SettingsData {
  symbol: string;
  id: string;
  overlayTitle?: string;
}

/** One editable anchor row: its name and which of time and price it has. */
export interface AnchorField {
  label: string;
  time: boolean;
  price: boolean;
}

const NAMED: Partial<Record<DrawingType, string[]>> = {
  trend: ["Start", "End"],
  ray: ["Start", "Aim point"],
  extended: ["First point", "Second point"],
  info: ["Start", "End"],
  arrow: ["Tail", "Tip"],
  hray: ["Start"],
  cross: ["Centre"],
  fib: ["Move start (1)", "Move end (0)"],
  fibExt: ["Move start", "Move end", "Pullback"],
  fibChannel: ["Base start", "Base end", "Width"],
  fibTime: ["First zone", "One unit later"],
  channel: ["Base start", "Base end", "Width"],
  pitchfork: ["Pivot", "Reaction 1", "Reaction 2"],
  gannFan: ["Origin", "1×1 point"],
  rect: ["Corner", "Opposite corner"],
  ellipse: ["Corner", "Opposite corner"],
  triangle: ["Corner 1", "Corner 2", "Corner 3"],
  text: ["Position"],
  note: ["Pin"],
  callout: ["Point", "Bubble"],
  priceLabel: ["Point"],
  stamp: ["Position"],
  measure: ["Start", "End"],
  priceRange: ["First price", "Second price"],
  dateRange: ["First date", "Second date"],
};

/**
 * The anchor rows a drawing's settings show, one per stored point. A horizontal line has only a
 * price and a vertical line only a time. The trade planner's target row holds its end time, and
 * its stop shares that time, so the stop row has a price only.
 */
export function anchorFields(type: DrawingType, count: number): AnchorField[] {
  if (type === "hline") return [{ label: "Price", time: false, price: true }];
  if (type === "vline") return [{ label: "Time", time: true, price: false }];
  if (isPlanner(type)) {
    return [
      { label: "Entry", time: true, price: true },
      { label: "Target (and end time)", time: true, price: true },
      { label: "Stop", time: false, price: true },
    ].slice(0, count);
  }
  const names = NAMED[type] ?? [];
  return Array.from({ length: count }, (_, i) => ({ label: names[i] ?? `Point ${i + 1}`, time: true, price: true }));
}

/** Freehand strokes keep hundreds of points; their settings move them as a whole on the chart instead. */
export const editsAnchors = (type: DrawingType) => type !== "brush" && type !== "highlighter";

/**
 * The drawing's points after editing anchor `index`. A planner's stop keeps the target's time
 * (its right edge), so editing the target time moves both.
 */
export function withAnchor(points: readonly Anchor[], type: DrawingType, index: number, patch: Partial<Anchor>): Anchor[] {
  const out = points.map((p) => ({ ...p }));
  if (!out[index]) return out;
  out[index] = { ...out[index], ...patch };
  if (isPlanner(type) && index === 1 && patch.time != null && out[2]) out[2].time = patch.time;
  return out;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Unix seconds as a `datetime-local` value in UTC ("2026-11-22T14:05"), the zone every chart label uses. */
export function toUtcInput(sec: number): string {
  if (!Number.isFinite(sec)) return "";
  const d = new Date(Math.round(sec) * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** A `datetime-local` value read as UTC, in unix seconds; null when it is not a full date and time. */
export function fromUtcInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  const ms = Date.UTC(y, mo - 1, d, h, mi, Number.isFinite(s) ? s : 0);
  const check = new Date(ms);
  // Date.UTC rolls 31 Feb into March: reject dates that do not exist.
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) return null;
  return ms / 1000;
}

/** A price typed into an anchor field: any finite number; null otherwise. */
export function parsePrice(value: string): number | null {
  const t = value.trim().replace(/,/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export type IntervalPreset = "all" | "only" | "up" | "down";

/** Quick picks for "Show on": every timeframe, only the chart's, the chart's and longer, the chart's and shorter. */
export function intervalPreset(kind: IntervalPreset, current: Interval): Interval[] | null {
  const i = ALL_INTERVALS.indexOf(current);
  if (kind === "all" || i < 0) return null;
  if (kind === "only") return [current];
  return kind === "up" ? ALL_INTERVALS.slice(i) : ALL_INTERVALS.slice(0, i + 1);
}

/** Timeframes grouped as the timeframe menu groups them (Minutes, Hours, Days). */
export const INTERVAL_GROUPS: readonly { title: string; items: readonly { value: Interval; label: string }[] }[] = (() => {
  const out: { title: string; items: { value: Interval; label: string }[] }[] = [];
  for (const t of TIMEFRAMES) {
    const last = out[out.length - 1];
    if (last && last.title === t.group) last.items.push({ value: t.value, label: t.label });
    else out.push({ title: t.group, items: [{ value: t.value, label: t.label }] });
  }
  return out;
})();

/** Plain summary of where a drawing shows ("Every timeframe", "1H only", "4 timeframes", "No timeframe"). */
export function intervalsSummary(intervals: readonly Interval[] | undefined): string {
  if (!intervals) return "Every timeframe";
  if (intervals.length === 0) return "No timeframe";
  if (intervals.length === 1) return `${TIMEFRAMES.find((t) => t.value === intervals[0])?.label ?? intervals[0]} only`;
  return `${intervals.length} timeframes`;
}

/** Opens the settings dialog of drawing `id` on `symbol`, titled with the drawing's name. */
export function openDrawingSettings(openOverlay: (id: string, data?: unknown) => void, symbol: string, id: string) {
  const d = drawingsFor(symbol).find((x) => x.id === id);
  if (!d) return;
  openOverlay(SETTINGS_OVERLAY_ID, { symbol, id, overlayTitle: `${drawingName(d)}: settings` } satisfies SettingsData);
}

/** True when the draft differs from the saved drawing (Save is offered only then). */
export const changed = (a: Drawing, b: Drawing) => JSON.stringify(a) !== JSON.stringify(b);
