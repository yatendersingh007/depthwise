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
