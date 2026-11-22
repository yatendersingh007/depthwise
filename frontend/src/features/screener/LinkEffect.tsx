"use client";

import { useEffect, useRef } from "react";
import { useWorkspace } from "@/lib/workspace";
import { SCREENER_ID } from "./ScreenerPanel";
import { draftFromSearch } from "./store";

/** A shared scan link (`?scan=…`) opens the Screener tab on load, so the recipient sees the scan. */
export default function ScreenerLinkEffect() {
  const ws = useWorkspace();
  const openDock = useRef(ws.openDockTab);
  useEffect(() => {
    openDock.current = ws.openDockTab;
  });
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !draftFromSearch(window.location.search)) return;
    // After the page has restored its saved dock state, which would otherwise close the tab again.
    const t = setTimeout(() => {
      done.current = true;
      openDock.current(SCREENER_ID);
    }, 0);
    return () => clearTimeout(t);
  }, []);
  return null;
}
