"use client";

import { useEffect, useRef } from "react";

/** Closes a popup on an outside press or Escape, and returns focus to its trigger on Escape. */
export function useDismiss<T extends HTMLElement = HTMLDivElement>(open: boolean, close: () => void) {
  const ref = useRef<T>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      // A field inside the popup handles its own Escape (e.g. cancels a rename).
      if (e.key !== "Escape" || (typing(e) && ref.current?.contains(e.target as Node))) return;
      e.stopPropagation();
      closeRef.current();
      ref.current?.querySelector<HTMLElement>("[aria-expanded]")?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return ref;
}

export function Stat({ label, value, tone, hint }: { label: string; value: string; tone?: number; hint?: string }) {
  return (
    <div className="stat">
      <span>{label}</span>
      <b className={`num ${tone == null ? "" : tone > 0 ? "up" : tone < 0 ? "down" : ""}`}>{value}</b>
      {hint && <small>{hint}</small>}
    </div>
  );
}

const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"]);

/** True when a key event comes from a text field (shortcuts must not fire while typing). */
export const typing = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  // Checkboxes, radios and buttons take no text, so Escape on them still closes the popup.
  if (el.tagName === "INPUT") return !NON_TEXT_INPUTS.has((el as HTMLInputElement).type);
  return el.tagName === "SELECT" || el.tagName === "TEXTAREA" || !!el.isContentEditable;
};
