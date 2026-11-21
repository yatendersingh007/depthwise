"use client";

import { useCallback } from "react";
import { useWorkspace } from "@/lib/workspace";
import { endReplay, exitOutcome } from "./store";

export const SUMMARY_OVERLAY = "replay.summary";
export const REPLAY_DOCK_TAB = "replay";

/** Ends the rewind and shows its results (trades, P&L, win rate and buy & hold). */
export function useExitReplay() {
  const ws = useWorkspace();
  return useCallback(
    (reason?: string) => {
      const out = exitOutcome(endReplay(), reason);
      if (!out) return;
      if ("summary" in out) {
        ws.openOverlay(SUMMARY_OVERLAY, out.summary);
        if (reason) ws.notify({ kind: "alert", title: "Rewind ended", body: reason });
      } else ws.notify({ kind: "alert", title: "Rewind ended", body: out.note });
    },
    [ws],
  );
}
