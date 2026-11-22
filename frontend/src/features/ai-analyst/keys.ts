/**
 * Keyboard chords of the AI analyst. E is the Ellipse drawing key (features/drawings/tools.ts) and
 * Alt+K opens a price alert, so the "Explain selection" range tool uses Alt+Q ("question") and the
 * panel itself Alt+Y; no drawing key or other chord in the app uses either.
 */
export const AI_RANGE_KEY = { code: "KeyQ", label: "Alt+Q" } as const;
export const AI_PANEL_KEY = { code: "KeyY", label: "Alt+Y" } as const;

interface Chord {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  code: string;
  target: EventTarget | null;
}

/** True when keys typed at `target` belong to a text field (inputs, text areas, selects, contenteditable). */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as { tagName?: unknown; isContentEditable?: unknown } | null;
  if (!el || typeof el !== "object") return false;
  return el.isContentEditable === true || (typeof el.tagName === "string" && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName.toUpperCase()));
}

const altOnly = (e: Chord) => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;

/** The chord that toggles the range tool: Alt+Q alone, and never while typing in a field. */
export function isRangeToolChord(e: Chord): boolean {
  return altOnly(e) && e.code === AI_RANGE_KEY.code && !isTypingTarget(e.target);
}

/**
 * The chord that moves between the chart and the analyst panel: Alt+Y alone. It also works from the
 * panel's own message box (to leave it), but not while typing in any other field.
 */
export function isPanelChord(e: Chord, fromPanel: boolean): boolean {
  return altOnly(e) && e.code === AI_PANEL_KEY.code && (fromPanel || !isTypingTarget(e.target));
}

/** What one Escape press does in the panel, innermost layer first. */
export type EscapeStep = "closeHistory" | "stop" | "cancelSelect" | "clearRange" | "leave";

/**
 * Layered Escape: the history list closes first, then a streaming answer stops, then an armed range
 * tool is cancelled, then a selected range is cleared; with nothing left, focus goes back to the chart.
 */
export function escapeStep(s: { historyOpen: boolean; streaming: boolean; selecting: boolean; hasRange: boolean }): EscapeStep {
  if (s.historyOpen) return "closeHistory";
  if (s.streaming) return "stop";
  if (s.selecting) return "cancelSelect";
  if (s.hasRange) return "clearRange";
  return "leave";
}
