import { rewindOwnsCell, type ReplaySession } from "@/features/layouts-replay/replay/store";
import type { Drawing } from "./model";

/**
 * Time of the newest bar Rewind shows on this cell, or null when the cell shows live data.
 * While the session is still loading nothing is known yet, so every anchored drawing is cut.
 */
export function replayCutoff(s: ReplaySession | null, cell: number, symbol: string): number | null {
  if (!s || !rewindOwnsCell(s, cell, symbol)) return null;
  if (s.phase === "loading") return -Infinity;
  return s.bars[s.cursor]?.time ?? -Infinity;
}

/**
 * Drawings a rewound chart may show: any drawing with an anchor after the replay cursor is left out,
 * so levels drawn with hindsight (a fib on a later swing, a line to a later high) do not give the
 * future away. A null cutoff (live data) keeps the list as it is.
 */
export function drawingsBefore(ds: Drawing[], cutoff: number | null): Drawing[] {
  if (cutoff == null) return ds;
  return ds.filter((d) => d.points.every((p) => p.time <= cutoff));
}
