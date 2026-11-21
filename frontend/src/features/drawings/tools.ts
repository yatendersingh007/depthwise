import { chartPalette } from "@/lib/theme";
import type { Drawing, DrawingType, LineDash } from "./model";

/** What the rail can arm: a drawing tool, the price-alert tool, or the plain cursor. */
export type Tool = "cursor" | "alert" | DrawingType;

/**
 * How a tool is placed: a fixed number of clicks (press-drag also places the
 * first two), a path (click points, Enter or double-click to finish), or
 * freehand (press, drag, release).
 */
export type Placement = { kind: "points"; count: number } | { kind: "path" } | { kind: "freehand" };

export type GroupId = "lines" | "channels" | "fib" | "shapes" | "annotate" | "measure";

export interface ToolDef {
  id: DrawingType;
  label: string;
  group: GroupId;
  placement: Placement;
  /** Alt + this KeyboardEvent.code arms the tool (with Shift when `shift`). */
  key?: { code: string; shift?: boolean };
  /** Hint per placement step. */
  hints: string[];
  /** "content": the text is the drawing (asks for it after placing); "label": optional caption. */
  text?: "content" | "label";
  /** Has a fill whose opacity can be styled. */
  fill?: boolean;
  /** Draws with the line styles (width, dash). */
  stroke?: boolean;
  /** Uses its own colors (Fib levels, position zones) rather than the drawing color. */
  ownColors?: boolean;
}

const pts = (count: number): Placement => ({ kind: "points", count });

export const TOOLS: readonly ToolDef[] = [
  { id: "trend", label: "Trend line", group: "lines", placement: pts(2), key: { code: "KeyT" }, hints: ["Click the start of the trend line", "Click the end"], text: "label", stroke: true },
  { id: "ray", label: "Ray", group: "lines", placement: pts(2), key: { code: "KeyR" }, hints: ["Click where the ray starts", "Click a second point to aim it"], text: "label", stroke: true },
  { id: "extended", label: "Extended line", group: "lines", placement: pts(2), key: { code: "KeyX" }, hints: ["Click a first point on the line", "Click a second point"], text: "label", stroke: true },
  { id: "info", label: "Info line", group: "lines", placement: pts(2), key: { code: "KeyI" }, hints: ["Click the start", "Click the end to see change, bars and angle"], stroke: true },
  { id: "arrow", label: "Arrow", group: "lines", placement: pts(2), hints: ["Click where the arrow starts", "Click where it points"], text: "label", stroke: true },
  { id: "hline", label: "Horizontal line", group: "lines", placement: pts(1), key: { code: "KeyH" }, hints: ["Click to place a horizontal line"], text: "label", stroke: true },
  { id: "hray", label: "Horizontal ray", group: "lines", placement: pts(1), key: { code: "KeyJ" }, hints: ["Click where the horizontal ray starts"], text: "label", stroke: true },
  { id: "vline", label: "Vertical line", group: "lines", placement: pts(1), key: { code: "KeyV" }, hints: ["Click to place a vertical line"], text: "label", stroke: true },
  { id: "cross", label: "Cross line", group: "lines", placement: pts(1), key: { code: "KeyC" }, hints: ["Click to place a cross line"], stroke: true },

  { id: "channel", label: "Parallel channel", group: "channels", placement: pts(3), key: { code: "KeyP", shift: true }, hints: ["Click the start of the base line", "Click the end of the base line", "Move to set the width, then click"], text: "label", fill: true, stroke: true },
  { id: "pitchfork", label: "Pitchfork (Andrews)", group: "channels", placement: pts(3), hints: ["Click the pivot", "Click the first reaction point", "Click the second reaction point"], fill: true, stroke: true },

  { id: "fib", label: "Fib retracement", group: "fib", placement: pts(2), key: { code: "KeyF" }, hints: ["Click the start of the move (level 1)", "Click the end of the move (level 0)"], ownColors: true },
  { id: "fibExt", label: "Trend-based Fib extension", group: "fib", placement: pts(3), hints: ["Click the start of the move", "Click the end of the move", "Click the retracement point to project from"], ownColors: true },
  { id: "fibChannel", label: "Fib channel", group: "fib", placement: pts(3), hints: ["Click the start of the base line", "Click the end of the base line", "Move to set the channel width, then click"], ownColors: true },
  { id: "fibTime", label: "Fib time zones", group: "fib", placement: pts(2), hints: ["Click the first zone", "Click to set one time unit"], stroke: true },
  { id: "gannFan", label: "Gann fan", group: "fib", placement: pts(2), hints: ["Click the fan's origin", "Click to set the 1×1 angle"], stroke: true },

  { id: "rect", label: "Rectangle", group: "shapes", placement: pts(2), key: { code: "KeyR", shift: true }, hints: ["Click the first corner", "Click the opposite corner"], text: "label", fill: true, stroke: true },
  { id: "ellipse", label: "Ellipse", group: "shapes", placement: pts(2), key: { code: "KeyE" }, hints: ["Click a corner of the ellipse's box", "Click the opposite corner"], text: "label", fill: true, stroke: true },
  { id: "triangle", label: "Triangle", group: "shapes", placement: pts(3), hints: ["Click the first corner", "Click the second corner", "Click the third corner"], text: "label", fill: true, stroke: true },
  { id: "path", label: "Path", group: "shapes", placement: { kind: "path" }, hints: ["Click to start the path", "Click to add points; Enter or double-click to finish"], stroke: true },
  { id: "brush", label: "Brush", group: "shapes", placement: { kind: "freehand" }, key: { code: "KeyB" }, hints: ["Press and drag to draw"], stroke: true },
  { id: "highlighter", label: "Highlighter", group: "shapes", placement: { kind: "freehand" }, hints: ["Press and drag to highlight"] },

  { id: "text", label: "Text", group: "annotate", placement: pts(1), key: { code: "KeyT", shift: true }, hints: ["Click where the text should go"], text: "content" },
  { id: "callout", label: "Callout", group: "annotate", placement: pts(2), hints: ["Click the point to call out", "Click where the bubble goes"], text: "content", fill: true },
  { id: "priceLabel", label: "Price label", group: "annotate", placement: pts(1), hints: ["Click a price to label"], text: "label" },
  { id: "note", label: "Anchored note", group: "annotate", placement: pts(1), key: { code: "KeyN" }, hints: ["Click where to pin the note"], text: "content" },

  { id: "priceRange", label: "Price range", group: "measure", placement: pts(2), hints: ["Click the first price", "Click the second price"] },
  { id: "dateRange", label: "Date range", group: "measure", placement: pts(2), hints: ["Click the first date", "Click the second date"] },
  { id: "measure", label: "Date and price range", group: "measure", placement: pts(2), key: { code: "KeyM" }, hints: ["Click the start of the range", "Click the end of the range"] },
  { id: "long", label: "Long position", group: "measure", placement: pts(1), key: { code: "KeyL" }, hints: ["Click the entry price of the long"], ownColors: true },
  { id: "short", label: "Short position", group: "measure", placement: pts(1), key: { code: "KeyS" }, hints: ["Click the entry price of the short"], ownColors: true },
];

const BY_ID = new Map(TOOLS.map((t) => [t.id, t]));
export const toolDef = (id: DrawingType): ToolDef => BY_ID.get(id)!;

export const GROUPS: readonly { id: GroupId; label: string }[] = [
  { id: "lines", label: "Lines" },
  { id: "channels", label: "Channels and pitchforks" },
  { id: "fib", label: "Fibonacci and Gann" },
  { id: "shapes", label: "Shapes and brushes" },
  { id: "annotate", label: "Text and notes" },
  { id: "measure", label: "Measure and positions" },
];

export const toolsIn = (group: GroupId) => TOOLS.filter((t) => t.group === group);

/** A clone lands this many bars to the right of the original. */
export const CLONE_BARS = 3;

/** Opens a new price alert at the crosshair price of the focused chart (else its last price). */
export const ALERT_KEY = { code: "KeyK" };

type Chord = { altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; code: string };

/** True for the alert-at-crosshair shortcut. */
export const isAlertKey = (e: Chord) => e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === ALERT_KEY.code;

/** True for the keys that open the chart's context menu from the keyboard (Menu key, Shift+F10). */
export const isMenuKey = (e: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }) =>
  !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"));
/** Toggles the magnet. */
export const MAGNET_KEY = { code: "KeyG" };

/** Hides or shows everything on the canvas (Canvas controls, "objects off"). */
export const HIDE_ALL_KEY = { code: "KeyO", shift: true };

/** True for the hide-everything shortcut. */
export const isHideAllKey = (e: { altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; code: string }) =>
  e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === HIDE_ALL_KEY.code;

export const shortcutLabel = (key: { code: string; shift?: boolean } | undefined) =>
  key ? `Alt+${key.shift ? "Shift+" : ""}${key.code.replace(/^Key/, "")}` : "";

// --- Styles ---------------------------------------------------------------------------

/** Colors offered for drawings: a data palette readable on both themes (DESIGN.md §4). */
export const DRAWING_COLORS = ["#3b9eff", "#22c55e", "#ef4444", "#f5b942", "#b07cff", "#2dd4bf", "#f472b6", "#8b93a7"];

/** Fib level colors (one per level, cycling). */
export const FIB_COLORS = ["#8b93a7", "#f23645", "#ff9800", "#4caf50", "#089981", "#00bcd4", "#8b93a7", "#2962ff", "#b07cff", "#f23645", "#e91e63"];

const DEFAULT_COLOR: Partial<Record<DrawingType, string>> = {
  hline: "#f5b942",
  hray: "#f5b942",
  vline: "#8b93a7",
  cross: "#8b93a7",
  rect: "#b07cff",
  ellipse: "#b07cff",
  triangle: "#b07cff",
  channel: "#2dd4bf",
  pitchfork: "#2dd4bf",
  fib: "#8b93a7",
  fibExt: "#8b93a7",
  fibChannel: "#8b93a7",
  fibTime: "#00bcd4",
  gannFan: "#ff9800",
  brush: "#f472b6",
  highlighter: "#f5b942",
  note: "#f5b942",
  callout: "#3b9eff",
};

export interface ResolvedStyle {
  color: string;
  width: number;
  dash: LineDash;
  fill: number;
}

/** Uncolored text follows the theme's chart text color, so it stays readable after a theme switch. */
function defaultColor(type: DrawingType): string {
  if (type === "text") return chartPalette().text;
  return DEFAULT_COLOR[type] ?? DRAWING_COLORS[0];
}

export function styleOf(d: Drawing): ResolvedStyle {
  return {
    color: d.color ?? defaultColor(d.type),
    width: d.width ?? (d.type === "brush" ? 2 : d.type === "highlighter" ? 3 : 1.5),
    dash: d.dash ?? (d.type === "fibTime" ? "dashed" : "solid"),
    fill: d.fill ?? (d.type === "callout" ? 0.9 : 0.12),
  };
}

export const DASH_PATTERNS: Record<LineDash, number[]> = { solid: [], dashed: [6, 4], dotted: [1.5, 3] };

/** Human name of a drawing for lists and the style bar ("Text: Breakout"). */
export function drawingName(d: Drawing) {
  const label = toolDef(d.type).label;
  return d.text ? `${label}: ${d.text.length > 28 ? `${d.text.slice(0, 27)}…` : d.text}` : label;
}
