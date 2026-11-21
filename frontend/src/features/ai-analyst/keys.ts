/**
 * Keyboard chord for the analyst's "Explain selection" range tool. E is the Ellipse drawing key
 * (features/drawings/tools.ts) and Alt+K opens a price alert, so the analyst uses Alt+Q
 * ("question"), which no drawing key or other chord in the app uses.
 */
export const AI_RANGE_KEY = { code: "KeyQ", label: "Alt+Q" } as const;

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

/** The chord that toggles the range tool: Alt+Q alone, and never while typing in a field. */
export function isRangeToolChord(e: Chord): boolean {
  return e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === AI_RANGE_KEY.code && !isTypingTarget(e.target);
}
