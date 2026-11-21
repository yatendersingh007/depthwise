import { chartPalette, type ChartPalette } from "@/lib/theme";
import type { Drawing, DrawingType, LineDash } from "./model";

/** What the rail can arm: a drawing tool, the price-alert tool, or the plain cursor. */
export type Tool = "cursor" | "alert" | DrawingType;

/**
 * How a tool is placed: a fixed number of clicks (press-drag also places the
 * first two), a path (click points, Enter or double-click to finish), or
 * freehand (press, drag, release).
 */
export type Placement = { kind: "points"; count: number } | { kind: "path" } | { kind: "freehand" };

export type GroupId = "lines" | "levels" | "shapes" | "notes" | "planner";

/** A key that arms a tool or runs a canvas action: a single key (optionally with Shift) on the focused chart. */
export interface Binding {
  /** KeyboardEvent.code, so the binding sits on the same physical key on every layout. */
  code: string;
  shift?: boolean;
  /** Only the fixed alert chord uses Alt; rebindable keys are single keys. */
  alt?: boolean;
}

export interface ToolDef {
  id: DrawingType;
  label: string;
  group: GroupId;
  placement: Placement;
  /** Default key on the focused chart (rebindable from the shortcuts sheet, see shortcuts.ts). */
  key?: Binding;
  /** Hint per placement step. */
  hints: string[];
  /** "content": the text is the drawing (asks for it after placing); "label": optional caption. */
  text?: "content" | "label";
  /** Has a fill whose opacity can be styled. */
  fill?: boolean;
  /** Draws with the line styles (width, dash). */
  stroke?: boolean;
  /** Uses its own colors (Fib levels, planner zones) rather than the drawing color. */
  ownColors?: boolean;
  /** Not listed in the rail: reached through another tool (the short side of the trade planner). */
  hidden?: boolean;
}

const pts = (count: number): Placement => ({ kind: "points", count });
const k = (letter: string, shift = false): Binding => ({ code: `Key${letter}`, ...(shift ? { shift: true } : {}) });

const PLANNER_HINTS = ["Click the entry price. Switch between Long and Short from the style bar"];

export const TOOLS: readonly ToolDef[] = [
  { id: "trend", label: "Trend line", group: "lines", placement: pts(2), key: k("L"), hints: ["Click the start of the line", "Click the end"], text: "label", stroke: true },
  { id: "ray", label: "Ray", group: "lines", placement: pts(2), key: k("R"), hints: ["Click where the ray starts", "Click a second point to aim it"], text: "label", stroke: true },
  { id: "extended", label: "Extended line", group: "lines", placement: pts(2), key: k("X"), hints: ["Click a first point on the line", "Click a second point"], text: "label", stroke: true },
  { id: "info", label: "Measure line", group: "lines", placement: pts(2), key: k("I"), hints: ["Click the start", "Click the end to see change, bars and angle"], stroke: true },
  { id: "arrow", label: "Arrow", group: "lines", placement: pts(2), key: k("A"), hints: ["Click where the arrow starts", "Click where it points"], text: "label", stroke: true },
  { id: "hline", label: "Horizontal line", group: "lines", placement: pts(1), key: k("H"), hints: ["Click to place a horizontal line"], text: "label", stroke: true },
  { id: "hray", label: "Horizontal ray", group: "lines", placement: pts(1), key: k("H", true), hints: ["Click where the horizontal ray starts"], text: "label", stroke: true },
  { id: "vline", label: "Vertical line", group: "lines", placement: pts(1), key: k("V"), hints: ["Click to place a vertical line"], text: "label", stroke: true },
  { id: "cross", label: "Cross line", group: "lines", placement: pts(1), key: k("V", true), hints: ["Click to place a cross line"], stroke: true },

  { id: "fib", label: "Fib retracement", group: "levels", placement: pts(2), key: k("F"), hints: ["Click the start of the move (level 1)", "Click the end of the move (level 0)"], ownColors: true },
  { id: "fibExt", label: "Fib projection", group: "levels", placement: pts(3), key: k("F", true), hints: ["Click the start of the move", "Click the end of the move", "Click the pullback point to project from"], ownColors: true },
  { id: "fibChannel", label: "Fib channel", group: "levels", placement: pts(3), hints: ["Click the start of the base line", "Click the end of the base line", "Move to set the channel width, then click"], ownColors: true },
  { id: "fibTime", label: "Fib time zones", group: "levels", placement: pts(2), hints: ["Click the first zone", "Click to set one time unit"], stroke: true },
  { id: "channel", label: "Parallel channel", group: "levels", placement: pts(3), key: k("C"), hints: ["Click the start of the base line", "Click the end of the base line", "Move to set the width, then click"], text: "label", fill: true, stroke: true },
  { id: "pitchfork", label: "Pitchfork", group: "levels", placement: pts(3), key: k("C", true), hints: ["Click the pivot", "Click the first reaction point", "Click the second reaction point"], fill: true, stroke: true },
  { id: "gannFan", label: "Gann fan", group: "levels", placement: pts(2), hints: ["Click the fan's origin", "Click to set the 1×1 angle"], stroke: true },

  { id: "rect", label: "Rectangle", group: "shapes", placement: pts(2), key: k("B"), hints: ["Click the first corner", "Click the opposite corner"], text: "label", fill: true, stroke: true },
  { id: "ellipse", label: "Ellipse", group: "shapes", placement: pts(2), key: k("E"), hints: ["Click a corner of the ellipse's box", "Click the opposite corner"], text: "label", fill: true, stroke: true },
  { id: "triangle", label: "Triangle", group: "shapes", placement: pts(3), hints: ["Click the first corner", "Click the second corner", "Click the third corner"], text: "label", fill: true, stroke: true },
  { id: "path", label: "Path", group: "shapes", placement: { kind: "path" }, hints: ["Click to start the path", "Click to add points; Enter or double-click to finish"], stroke: true },
  { id: "brush", label: "Brush", group: "shapes", placement: { kind: "freehand" }, key: k("D"), hints: ["Press and drag to draw"], stroke: true },
  { id: "highlighter", label: "Highlighter", group: "shapes", placement: { kind: "freehand" }, hints: ["Press and drag to highlight"] },

  { id: "text", label: "Text", group: "notes", placement: pts(1), key: k("T"), hints: ["Click where the text should go"], text: "content" },
  { id: "note", label: "Anchored note", group: "notes", placement: pts(1), key: k("N"), hints: ["Click where to pin the note"], text: "content" },
  { id: "callout", label: "Callout", group: "notes", placement: pts(2), key: k("N", true), hints: ["Click the point to call out", "Click where the bubble goes"], text: "content", fill: true },
  { id: "priceLabel", label: "Price label", group: "notes", placement: pts(1), hints: ["Click a price to label"], text: "label" },

  { id: "long", label: "Trade planner", group: "planner", placement: pts(1), key: k("P"), hints: PLANNER_HINTS, ownColors: true },
  { id: "short", label: "Trade planner", group: "planner", placement: pts(1), hints: PLANNER_HINTS, ownColors: true, hidden: true },
  { id: "measure", label: "Range", group: "planner", placement: pts(2), key: k("M"), hints: ["Click the start of the range", "Click the end of the range"] },
  { id: "priceRange", label: "Price range", group: "planner", placement: pts(2), hints: ["Click the first price", "Click the second price"] },
  { id: "dateRange", label: "Date range", group: "planner", placement: pts(2), hints: ["Click the first date", "Click the second date"] },
];

const BY_ID = new Map(TOOLS.map((t) => [t.id, t]));
export const toolDef = (id: DrawingType): ToolDef => BY_ID.get(id)!;

/** Tools grouped by what a trader is doing, not by geometry. */
export const GROUPS: readonly { id: GroupId; label: string }[] = [
  { id: "lines", label: "Lines" },
  { id: "levels", label: "Levels & Fibs" },
  { id: "shapes", label: "Shapes & Marks" },
  { id: "notes", label: "Notes" },
  { id: "planner", label: "Trade planner" },
];

/** The rail-visible tools of a group. */
export const toolsIn = (group: GroupId) => TOOLS.filter((t) => t.group === group && !t.hidden);

/** The two stored sides of the one trade planner tool. */
export const isPlanner = (t: string): t is "long" | "short" => t === "long" || t === "short";

/** A clone lands this many bars to the right of the original. */
export const CLONE_BARS = 3;

/** Opens a new price alert at the crosshair price of the focused chart (else its last price). A fixed chord. */
export const ALERT_KEY: Binding = { code: "KeyK", alt: true };

type Chord = { altKey: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; code: string };

/** True for the alert-at-crosshair shortcut. */
export const isAlertKey = (e: Chord) => e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === ALERT_KEY.code;

/** True for the keys that open the chart's context menu from the keyboard (Menu key, Shift+F10). */
export const isMenuKey = (e: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }) =>
  !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"));

const KEY_NAMES: Record<string, string> = {
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Backquote: "`",
};

/** Visible name of a KeyboardEvent.code ("KeyL" → "L", "Digit3" → "3"). */
export const keyName = (code: string) => KEY_NAMES[code] ?? code.replace(/^Key|^Digit/, "");

/** "L", "Shift+H", "Alt+K"; empty for no binding. */
export const shortcutLabel = (key: Binding | null | undefined) => (key ? `${key.alt ? "Alt+" : ""}${key.shift ? "Shift+" : ""}${keyName(key.code)}` : "");

// --- Styles ---------------------------------------------------------------------------

/**
 * Colors offered for drawings: the theme's data palette (`--data-1..8`, DESIGN.md §4). A drawing
 * stores the token ("data-3"), so its color follows the light and dark themes. Older drawings may
 * still hold a hex color, which is kept as is.
 */
export const DRAWING_COLORS = ["data-1", "data-2", "data-3", "data-4", "data-5", "data-6", "data-7", "data-8"] as const;
export type ColorToken = (typeof DRAWING_COLORS)[number];

/** Names of the data palette colors, for swatch labels. */
export const COLOR_NAMES: Record<ColorToken, string> = {
  "data-1": "Blue",
  "data-2": "Teal",
  "data-3": "Gold",
  "data-4": "Violet",
  "data-5": "Pink",
  "data-6": "Lime",
  "data-7": "Orange",
  "data-8": "Slate",
};

/** True for a stored data-palette color token. */
export const isColorToken = (c: string): c is ColorToken => /^data-[1-8]$/.test(c);

/** A stored color (data token or hex) as a canvas color in `palette`. */
export function colorValue(c: string, palette: ChartPalette = chartPalette()): string {
  if (!isColorToken(c)) return c;
  return palette.data[Number(c.slice(5)) - 1] ?? palette.line;
}

/** Fib level colors as data-palette slots, one per level and cycling: our own hue order, kept off the up/down hues. */
const FIB_ORDER = [8, 4, 1, 2, 3, 7, 8, 5, 6, 4, 1];

/** Color of Fib level `i` in `palette`. */
export const fibColor = (palette: ChartPalette, i: number) => palette.data[FIB_ORDER[i % FIB_ORDER.length] - 1] ?? palette.line;

const DEFAULT_COLOR: Partial<Record<DrawingType, ColorToken>> = {
  hline: "data-3",
  hray: "data-3",
  vline: "data-8",
  cross: "data-8",
  rect: "data-4",
  ellipse: "data-4",
  triangle: "data-4",
  channel: "data-2",
  pitchfork: "data-2",
  fib: "data-8",
  fibExt: "data-8",
  fibChannel: "data-8",
  fibTime: "data-2",
  gannFan: "data-7",
  brush: "data-5",
  highlighter: "data-3",
  note: "data-3",
  callout: "data-1",
};

export interface ResolvedStyle {
  color: string;
  width: number;
  dash: LineDash;
  fill: number;
}

/** Uncolored text follows the theme's chart text color, so it stays readable after a theme switch. */
function defaultColor(type: DrawingType, palette: ChartPalette): string {
  if (type === "text") return palette.text;
  return colorValue(DEFAULT_COLOR[type] ?? DRAWING_COLORS[0], palette);
}

/** The stored color a drawing shows (token or hex; "" for theme text), for the swatch picker. */
export const colorKey = (d: Drawing): string => d.color ?? (d.type === "text" ? "" : (DEFAULT_COLOR[d.type] ?? DRAWING_COLORS[0]));

/** Style of a drawing with every color resolved for the current theme (read at paint time). */
export function styleOf(d: Drawing, palette: ChartPalette = chartPalette()): ResolvedStyle {
  return {
    color: d.color ? colorValue(d.color, palette) : defaultColor(d.type, palette),
    width: d.width ?? (d.type === "brush" ? 2 : d.type === "highlighter" ? 3 : 1.5),
    dash: d.dash ?? (d.type === "fibTime" ? "dashed" : "solid"),
    fill: d.fill ?? (d.type === "callout" ? 0.9 : 0.12),
  };
}

export const DASH_PATTERNS: Record<LineDash, number[]> = { solid: [], dashed: [6, 4], dotted: [1.5, 3] };

/** Human name of a drawing for lists and the style bar ("Text: Breakout", "Trade planner (Short)"). */
export function drawingName(d: Drawing) {
  const label = isPlanner(d.type) ? `Trade planner (${d.type === "long" ? "Long" : "Short"})` : toolDef(d.type).label;
  return d.text ? `${label}: ${d.text.length > 28 ? `${d.text.slice(0, 27)}…` : d.text}` : label;
}
