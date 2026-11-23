import { chartPalette, type ChartPalette } from "@/lib/theme";
import type { Drawing, DrawingType, LineDash } from "./model";

/** What the rail can arm: a drawing tool, the price-alert tool, the eraser, or the plain cursor. */
export type Tool = "cursor" | "alert" | "eraser" | DrawingType;

/** True when `t` places a drawing (not the cursor, the alert tool or the eraser). */
export const isDrawingTool = (t: Tool): t is DrawingType => t !== "cursor" && t !== "alert" && t !== "eraser";

/** How the pointer looks over the chart while the cursor tool is armed. */
export type CursorStyle = "cross" | "dot" | "arrow";
export const CURSOR_STYLES: readonly { id: CursorStyle; label: string; help: string }[] = [
  { id: "cross", label: "Crosshair", help: "Lines follow the pointer, so price and time read off both axes." },
  { id: "dot", label: "Dot", help: "A small dot instead of lines, for a cleaner view. The axis labels stay." },
  { id: "arrow", label: "Plain arrow", help: "The normal pointer with no lines. The axis labels stay." },
];
export const isCursorStyle = (v: unknown): v is CursorStyle => CURSOR_STYLES.some((c) => c.id === v);

/** One line on the eraser, for its flyout row and the chart hint. */
export const ERASER_HELP = "Click a drawing to remove it. Locked drawings stay. Esc puts the eraser away.";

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
  /** Sub-section heading inside the group's flyout. */
  section: string;
  /** One line: what the tool is for and how to place it. */
  help: string;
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
  // Lines
  { id: "trend", label: "Trend line", group: "lines", section: "Lines", help: "A straight line between two points. Click the start, then the end.", placement: pts(2), key: k("L"), hints: ["Click the start of the line", "Click the end"], text: "label", stroke: true },
  { id: "ray", label: "Ray", group: "lines", section: "Lines", help: "A line from a point that runs on to the right edge. Click the start, then a point to aim it.", placement: pts(2), key: k("R"), hints: ["Click where the ray starts", "Click a second point to aim it"], text: "label", stroke: true },
  { id: "extended", label: "Extended line", group: "lines", section: "Lines", help: "A line through two points that crosses the whole chart. Click two points on it.", placement: pts(2), key: k("X"), hints: ["Click a first point on the line", "Click a second point"], text: "label", stroke: true },
  { id: "info", label: "Measure line", group: "lines", section: "Lines", help: "A line that reports its price change, bar count and angle. Click the start, then the end.", placement: pts(2), key: k("I"), hints: ["Click the start", "Click the end to see change, bars and angle"], stroke: true },
  { id: "arrow", label: "Arrow", group: "lines", section: "Lines", help: "Points at something on the chart. Click the tail, then the tip.", placement: pts(2), key: k("A"), hints: ["Click where the arrow starts", "Click where it points"], text: "label", stroke: true },
  { id: "hline", label: "Horizontal line", group: "lines", section: "Levels across the chart", help: "A price level across the whole chart. One click on the price.", placement: pts(1), key: k("H"), hints: ["Click to place a horizontal line"], text: "label", stroke: true },
  { id: "hray", label: "Horizontal ray", group: "lines", section: "Levels across the chart", help: "A price level from a point on to the right edge. One click where it starts.", placement: pts(1), key: k("H", true), hints: ["Click where the horizontal ray starts"], text: "label", stroke: true },
  { id: "vline", label: "Vertical line", group: "lines", section: "Levels across the chart", help: "Marks a moment in time. One click on the bar.", placement: pts(1), key: k("V"), hints: ["Click to place a vertical line"], text: "label", stroke: true },
  { id: "cross", label: "Cross line", group: "lines", section: "Levels across the chart", help: "A horizontal and a vertical line through one point. One click.", placement: pts(1), key: k("V", true), hints: ["Click to place a cross line"], stroke: true },

  // Levels & Fibs
  { id: "fib", label: "Fib retracement", group: "levels", section: "Fibonacci", help: "Pullback levels inside a move. Click the start of the move, then its end.", placement: pts(2), key: k("F"), hints: ["Click the start of the move (level 1)", "Click the end of the move (level 0)"], ownColors: true },
  { id: "fibExt", label: "Fib projection", group: "levels", section: "Fibonacci", help: "Projects a move's size from a pullback. Click the move's start, its end, then the pullback.", placement: pts(3), key: k("F", true), hints: ["Click the start of the move", "Click the end of the move", "Click the pullback point to project from"], ownColors: true },
  { id: "fibChannel", label: "Fib channel", group: "levels", section: "Fibonacci", help: "Parallel lines at Fibonacci widths. Click both ends of the base line, then set the width.", placement: pts(3), key: k("Y"), hints: ["Click the start of the base line", "Click the end of the base line", "Move to set the channel width, then click"], ownColors: true },
  { id: "fibTime", label: "Fib time zones", group: "levels", section: "Fibonacci", help: "Vertical lines at Fibonacci bar counts. Click the start, then one time unit later.", placement: pts(2), key: k("Y", true), hints: ["Click the first zone", "Click to set one time unit"], stroke: true },
  { id: "channel", label: "Parallel channel", group: "levels", section: "Channels and forks", help: "Two parallel lines with a shaded band. Click both ends of the base line, then set the width.", placement: pts(3), key: k("C"), hints: ["Click the start of the base line", "Click the end of the base line", "Move to set the width, then click"], text: "label", fill: true, stroke: true },
  { id: "pitchfork", label: "Pitchfork", group: "levels", section: "Channels and forks", help: "A median line and two parallels from three pivots. Click the pivot, then two reaction points.", placement: pts(3), key: k("C", true), hints: ["Click the pivot", "Click the first reaction point", "Click the second reaction point"], fill: true, stroke: true },
  { id: "gannFan", label: "Gann fan", group: "levels", section: "Angles", help: "Angled lines fanning out from one point. Click the origin, then a point that sets the 1×1 angle.", placement: pts(2), key: k("W"), hints: ["Click the fan's origin", "Click to set the 1×1 angle"], stroke: true },

  // Shapes & Marks
  { id: "rect", label: "Rectangle", group: "shapes", section: "Shapes", help: "A shaded box to mark a zone. Click one corner, then the opposite one.", placement: pts(2), key: k("B"), hints: ["Click the first corner", "Click the opposite corner"], text: "label", fill: true, stroke: true },
  { id: "ellipse", label: "Ellipse", group: "shapes", section: "Shapes", help: "An oval around an area. Click one corner of its box, then the opposite one.", placement: pts(2), key: k("E"), hints: ["Click a corner of the ellipse's box", "Click the opposite corner"], text: "label", fill: true, stroke: true },
  { id: "triangle", label: "Triangle", group: "shapes", section: "Shapes", help: "A three-sided shape. Click its three corners.", placement: pts(3), key: k("B", true), hints: ["Click the first corner", "Click the second corner", "Click the third corner"], text: "label", fill: true, stroke: true },
  { id: "path", label: "Path", group: "shapes", section: "Freehand", help: "A line through as many points as you like. Click each point; Enter or a double-click ends it.", placement: { kind: "path" }, key: k("L", true), hints: ["Click to start the path", "Click to add points; Enter or double-click to finish"], stroke: true },
  { id: "brush", label: "Brush", group: "shapes", section: "Freehand", help: "Freehand drawing. Press and drag.", placement: { kind: "freehand" }, key: k("D"), hints: ["Press and drag to draw"], stroke: true },
  { id: "highlighter", label: "Highlighter", group: "shapes", section: "Freehand", help: "A wide, see-through stroke. Press and drag over what to highlight.", placement: { kind: "freehand" }, key: k("D", true), hints: ["Press and drag to highlight"] },

  // Notes
  { id: "text", label: "Text", group: "notes", section: "Text", help: "Free text on the chart. Click, then type.", placement: pts(1), key: k("T"), hints: ["Click where the text should go"], text: "content" },
  { id: "note", label: "Anchored note", group: "notes", section: "Text", help: "A pin that opens its note on hover. Click to pin it, then type.", placement: pts(1), key: k("N"), hints: ["Click where to pin the note"], text: "content" },
  { id: "callout", label: "Callout", group: "notes", section: "Text", help: "A text bubble that points at a spot. Click the spot, then where the bubble goes.", placement: pts(2), key: k("N", true), hints: ["Click the point to call out", "Click where the bubble goes"], text: "content", fill: true },
  { id: "priceLabel", label: "Price label", group: "notes", section: "Labels", help: "A tag that shows the price it points at. One click on the price.", placement: pts(1), key: k("T", true), hints: ["Click a price to label"], text: "label" },
  { id: "stamp", label: "Stamp", group: "notes", section: "Stamps", help: "Drops an emoji or a word sticker on the chart. Pick one, then click.", placement: pts(1), key: k("Z"), hints: ["Click where the stamp goes. Pick another one under Stamps in the Notes menu"] },

  // Trade planner
  { id: "long", label: "Trade planner", group: "planner", section: "Plan a trade", help: "Plans a trade with entry, target and stop, and works out size and R:R. Click the entry price.", placement: pts(1), key: k("P"), hints: PLANNER_HINTS, ownColors: true },
  { id: "short", label: "Trade planner", group: "planner", section: "Plan a trade", help: "Plans a trade with entry, target and stop, and works out size and R:R. Click the entry price.", placement: pts(1), hints: PLANNER_HINTS, ownColors: true, hidden: true },
  { id: "measure", label: "Range", group: "planner", section: "Measure", help: "Price change, bars, time and volume between two points. Click the start, then the end.", placement: pts(2), key: k("M"), hints: ["Click the start of the range", "Click the end of the range"] },
  { id: "priceRange", label: "Price range", group: "planner", section: "Measure", help: "The distance between two prices, in price, % and ticks. Click the first price, then the second.", placement: pts(2), key: k("M", true), hints: ["Click the first price", "Click the second price"] },
  { id: "dateRange", label: "Date range", group: "planner", section: "Measure", help: "Bars, time and volume between two dates. Click the first date, then the second.", placement: pts(2), key: k("R", true), hints: ["Click the first date", "Click the second date"] },
];

/** The flyout sections of a group, in order, each with its rail-visible tools. */
export function sectionsOf(group: GroupId): { title: string; tools: ToolDef[] }[] {
  const out: { title: string; tools: ToolDef[] }[] = [];
  for (const t of toolsIn(group)) {
    const last = out[out.length - 1];
    if (last && last.title === t.section) last.tools.push(t);
    else out.push({ title: t.section, tools: [t] });
  }
  return out;
}

/** Folds case and accents, so "fib" finds "Fib", and "1x1" finds "1×1". */
const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/×/g, "x");

/**
 * Tools matching a search, best first: names that start with the query, then names with a word
 * that starts with it, then names containing it, then tools whose section or help mentions it.
 * Every word of the query must match somewhere. Empty query: no results.
 */
export function searchTools(query: string, tools: readonly ToolDef[] = TOOLS.filter((t) => !t.hidden)): ToolDef[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const scored: { t: ToolDef; score: number; i: number }[] = [];
  tools.forEach((t, i) => {
    const name = fold(t.label);
    const extra = fold(`${t.section} ${t.help}`);
    let score = 0;
    for (const w of words) {
      if (name.startsWith(w)) score += 4;
      else if (name.split(/[\s-]+/).some((p) => p.startsWith(w))) score += 3;
      else if (name.includes(w)) score += 2;
      else if (extra.includes(w)) score += 1;
      else return;
    }
    scored.push({ t, score, i });
  });
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((s) => s.t);
}

// --- Stamps -------------------------------------------------------------------------------

/** Emoji a stamp can be (content only: UI icons stay SVG), and word stickers painted as pills. */
export const STAMP_SETS: readonly { title: string; items: readonly { glyph: string; name: string }[] }[] = [
  {
    title: "Signals",
    items: [
      { glyph: "🚀", name: "Rocket" },
      { glyph: "🎯", name: "Target" },
      { glyph: "⚠️", name: "Warning" },
      { glyph: "🔥", name: "Fire" },
      { glyph: "💎", name: "Gem" },
      { glyph: "✅", name: "Check" },
      { glyph: "❌", name: "Cross" },
      { glyph: "⭐", name: "Star" },
      { glyph: "💰", name: "Money bag" },
      { glyph: "🔔", name: "Bell" },
      { glyph: "📌", name: "Pin" },
      { glyph: "🛑", name: "Stop sign" },
    ],
  },
  {
    title: "Mood",
    items: [
      { glyph: "🐂", name: "Bull" },
      { glyph: "🐻", name: "Bear" },
      { glyph: "👀", name: "Eyes" },
      { glyph: "🤔", name: "Thinking" },
      { glyph: "😬", name: "Grimace" },
      { glyph: "🎉", name: "Party" },
      { glyph: "🧠", name: "Brain" },
      { glyph: "💡", name: "Idea" },
      { glyph: "⏰", name: "Alarm clock" },
      { glyph: "❓", name: "Question" },
      { glyph: "🌙", name: "Moon" },
      { glyph: "🐳", name: "Whale" },
    ],
  },
];

/** Word stickers: short labels painted as a filled pill in the drawing color. */
export const STICKERS: readonly string[] = ["Breakout", "Support", "Resistance", "Entry", "Exit", "Watch", "Invalid", "Target hit"];

export const DEFAULT_STAMP = STAMP_SETS[0].items[0].glyph;

/** True for a stamp the picker offers (an emoji above or a sticker word). */
export const isKnownStamp = (s: string) => STICKERS.includes(s) || STAMP_SETS.some((set) => set.items.some((i) => i.glyph === s));

/** True when a stamp's text is a word sticker rather than an emoji. */
export const isSticker = (s: string) => STICKERS.includes(s) || !/\p{Extended_Pictographic}/u.test(s);

/** Readable name of a stamp, for lists and labels ("Rocket", "Breakout"). */
export const stampName = (s: string) => STAMP_SETS.flatMap((set) => set.items).find((i) => i.glyph === s)?.name ?? s;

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
  "data-7": "Magenta",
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
  stamp: "data-1",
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
    width: d.width ?? (d.type === "brush" || d.type === "stamp" ? 2 : d.type === "highlighter" ? 3 : 1.5),
    dash: d.dash ?? (d.type === "fibTime" ? "dashed" : "solid"),
    fill: d.fill ?? (d.type === "callout" ? 0.9 : 0.12),
  };
}

export const DASH_PATTERNS: Record<LineDash, number[]> = { solid: [], dashed: [6, 4], dotted: [1.5, 3] };

/** The tool's own name for a drawing ("Trend line", "Trade planner (Short)", "Stamp: Rocket"), ignoring any rename. */
export function toolName(d: Drawing) {
  if (isPlanner(d.type)) return `Trade planner (${d.type === "long" ? "Long" : "Short"})`;
  if (d.type === "stamp") return `Stamp: ${stampName(d.text ?? DEFAULT_STAMP)}`;
  return toolDef(d.type).label;
}

/** Human name of a drawing for lists and the style bar: its own name, else "Text: Breakout", "Trade planner (Short)". */
export function drawingName(d: Drawing) {
  if (d.name) return d.name;
  const label = toolName(d);
  if (d.type === "stamp") return label;
  return d.text ? `${label}: ${d.text.length > 28 ? `${d.text.slice(0, 27)}…` : d.text}` : label;
}

// --- Style presets ----------------------------------------------------------------------

/** The style fields a preset or a tool default carries. */
export const STYLE_KEYS = ["color", "width", "dash", "fill"] as const;
export type StylePatch = Partial<Pick<Drawing, (typeof STYLE_KEYS)[number]>>;

/** The style fields a drawing sets itself (unset ones follow the tool's defaults). */
export function stylePatchOf(d: Drawing): StylePatch {
  const out: StylePatch = {};
  if (d.color !== undefined) out.color = d.color;
  if (d.width !== undefined) out.width = d.width;
  if (d.dash !== undefined) out.dash = d.dash;
  if (d.fill !== undefined) out.fill = d.fill;
  return out;
}

/** The style fields that apply to a tool (no dash on a tool without lines, no color on Fib levels). */
export function styleFieldsFor(type: DrawingType): (typeof STYLE_KEYS)[number][] {
  const def = toolDef(type);
  const out: (typeof STYLE_KEYS)[number][] = [];
  if (!def.ownColors) out.push("color");
  if (def.stroke || type === "text" || type === "stamp") out.push("width");
  if (def.stroke) out.push("dash");
  if (def.fill) out.push("fill");
  return out;
}

/** Keeps only the fields that apply to `type`. */
export function patchFor(type: DrawingType, patch: StylePatch): StylePatch {
  const keep = styleFieldsFor(type);
  return Object.fromEntries(Object.entries(patch).filter(([k, v]) => v !== undefined && keep.includes(k as (typeof STYLE_KEYS)[number]))) as StylePatch;
}

/** Short description of a preset's look for its menu row ("Gold · 2px · dashed · fill 20%"). */
export function describeStyle(type: DrawingType, p: StylePatch): string {
  const parts: string[] = [];
  const textSize = type === "text" || type === "stamp";
  if (p.color) parts.push(isColorToken(p.color) ? COLOR_NAMES[p.color] : p.color);
  if (p.width != null) parts.push(textSize ? `size ${["S", "M", "L", "XL"][Math.min(3, Math.max(0, Math.round(p.width) - 1))]}` : `${p.width}px`);
  if (p.dash) parts.push(p.dash);
  if (p.fill != null) parts.push(`fill ${Math.round(p.fill * 100)}%`);
  return parts.join(" · ") || "Tool defaults";
}
