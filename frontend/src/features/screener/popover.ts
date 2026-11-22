"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

/** Gap kept between a popup and the bottom of the panel. */
const MARGIN = 8;

/**
 * Max height for a popup so it stays inside the screener panel (the dock can be short and clips
 * whatever overflows it); the popup scrolls past that. Measured when it opens.
 */
export function useFitHeight(open: boolean, popup: RefObject<HTMLElement | null>, min = 160): number | undefined {
  const [max, setMax] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) return;
    const el = popup.current;
    const panel = el?.closest<HTMLElement>("[data-panel]");
    if (!el || !panel) return;
    const room = panel.getBoundingClientRect().bottom - el.getBoundingClientRect().top - MARGIN;
    setMax(Math.max(min, Math.floor(room)));
  }, [open, popup, min]);
  return open ? max : undefined;
}

/**
 * Sideways shift (px) that brings a box spanning [left, right] inside [margin, viewport - margin].
 * A box wider than the room is pinned to the left margin so its start (the labels) stays readable.
 */
export function clampShiftX(left: number, right: number, viewport: number, margin = MARGIN): number {
  if (left < margin) return margin - left;
  const over = right - (viewport - margin);
  if (over <= 0) return 0;
  return -Math.min(over, left - margin);
}

/**
 * Sideways nudge for an anchored popup so it never opens off the edge of a narrow screen
 * (e.g. a right-aligned menu whose trigger sits near the left on a phone). Apply as `translate`.
 */
export function useClampX(open: boolean, popup: RefObject<HTMLElement | null>): number {
  const [dx, setDx] = useState(0);
  useLayoutEffect(() => {
    if (!open) {
      setDx(0);
      return;
    }
    const el = popup.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const viewport = document.documentElement.clientWidth || window.innerWidth;
    setDx(Math.round(clampShiftX(r.left, r.right, viewport)));
  }, [open, popup]);
  return open ? dx : 0;
}
