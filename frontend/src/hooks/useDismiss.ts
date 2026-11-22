"use client";

import { useEffect, useRef, type RefObject } from "react";

export type DismissReason = "outside" | "escape";

export interface DismissOptions {
  /** More elements that count as inside: the trigger button, a caret, a second portaled panel. */
  inside?: readonly RefObject<HTMLElement | null>[];
  /** Escape typed into a text field inside the popup goes to the field (it may clear a search first). */
  fieldsOwnEscape?: boolean;
}

const isField = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !["checkbox", "radio", "range", "button"].includes((t as HTMLInputElement).type)));

/**
 * The one way popups close: a press outside them (and outside `inside`), or Escape. Returns the
 * ref to put on the popup. `onDismiss` hears why, so it can give focus back to the trigger on
 * Escape but leave it where the user clicked on an outside press.
 *
 * Both listeners run in the capture phase on the window: chart cells stop pointer events for
 * their own gestures, and Escape is stopped here so the page's own Escape (disarming a drawing
 * tool, deselecting) does not run as well. Mark the popup `data-esc-layer` when it can open
 * inside an overlay, so the overlay stays open.
 */
export function useDismiss<T extends HTMLElement = HTMLDivElement>(open: boolean, onDismiss: (reason: DismissReason) => void, opts: DismissOptions = {}): RefObject<T | null> {
  const ref = useRef<T>(null);
  const latest = useRef({ onDismiss, opts });
  latest.current = { onDismiss, opts };

  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) => {
      if (!(t instanceof Node)) return false;
      if (ref.current?.contains(t)) return true;
      return (latest.current.opts.inside ?? []).some((r) => r.current?.contains(t));
    };
    const onDown = (e: PointerEvent) => {
      if (!inside(e.target)) latest.current.onDismiss("outside");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (latest.current.opts.fieldsOwnEscape && isField(e.target) && ref.current?.contains(e.target as Node)) return;
      e.stopPropagation();
      latest.current.onDismiss("escape");
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return ref;
}
