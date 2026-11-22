/**
 * Keys of the indicator legend and lists, kept pure so they are tested without a DOM.
 * Delete (or Backspace, for laptop keyboards) removes the selected indicator; Ctrl+Z / Ctrl+Y
 * (Ctrl+Shift+Z) undo and redo indicator changes. Keys typed into a field are never taken.
 */

interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
}

/** True when the key is typed into a text field, select or contenteditable. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as { tagName?: unknown; isContentEditable?: unknown } | null;
  if (!el || typeof el !== "object") return false;
  return el.isContentEditable === true || (typeof el.tagName === "string" && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName.toUpperCase()));
}

/** Delete or Backspace with no modifier, outside a text field. */
export const isDeleteKey = (e: KeyLike) => (e.key === "Delete" || e.key === "Backspace") && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingTarget(e.target);

export type LegendKey = "remove" | "undo" | "redo" | null;

/** What a key press means inside the legend when an indicator row is selected (or none is). */
export function legendKey(e: KeyLike, hasSelection: boolean): LegendKey {
  if (isTypingTarget(e.target)) return null;
  if (hasSelection && isDeleteKey(e)) return "remove";
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === "z" && !e.shiftKey) return "undo";
  if (k === "y" || (k === "z" && e.shiftKey)) return "redo";
  return null;
}
