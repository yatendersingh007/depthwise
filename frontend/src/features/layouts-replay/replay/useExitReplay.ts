"use client";

import { useCallback } from "react";
import { useWorkspace } from "@/lib/workspace";
import { endReplay } from "./store";

export const SUMMARY_OVERLAY = "replay.summary";
export const REPLAY_DOCK_TAB = "replay";

/** Ends the replay: shows the results when there were trades, otherwise a short note. */
export function useExitReplay() {
  const ws = useWorkspace();
  return useCallback(
    (reason?: string) => {
      const result = endReplay();
      // Any fill pays a fee, so fees > 0 means the replay account traded.
      if (result && (result.stats.trades > 0 || result.stats.fees > 0)) ws.openOverlay(SUMMARY_OVERLAY, result);
      else if (result || reason) {
        const bars = result ? `${result.stats.bars} bars replayed.` : "";
        ws.notify({ kind: "alert", title: "Bar replay ended", body: [reason, bars].filter(Boolean).join(" ") });
      }
    },
    [ws],
  );
}
