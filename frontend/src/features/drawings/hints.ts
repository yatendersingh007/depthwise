import { useSyncExternalStore } from "react";

export const ALERT_HINT = "Click a price level for a new alert, or press Enter to use the last price";

/**
 * A placement hint worded for the pointer in use: on touch screens "Click" reads "Tap" and the
 * keyboard-only part ("or press Enter...") is dropped, since there may be no keyboard.
 */
export function hintFor(text: string, coarse: boolean): string {
  if (!coarse) return text;
  return text
    .replace(/,? or press Enter[^.]*/i, "")
    .replace(/\bClick\b/g, "Tap")
    .replace(/\bclick\b/g, "tap");
}

const COARSE = "(pointer: coarse)";
const subscribe = (fn: () => void) => {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mq = window.matchMedia(COARSE);
  mq.addEventListener("change", fn);
  return () => mq.removeEventListener("change", fn);
};
const coarseNow = () => typeof window !== "undefined" && !!window.matchMedia?.(COARSE).matches;

/** True on touch-first devices (primary pointer is coarse). */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribe, coarseNow, () => false);
}
