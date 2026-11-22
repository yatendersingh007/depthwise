"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useChartInstance } from "@/lib/chartPluginHost";
import { useWorkspace } from "@/lib/workspace";
import RangeBar from "./chart/RangeBar";
import { FIcon } from "./icons";
import { cellIndexOf } from "./layouts/cells";
import LinkChip from "./layouts/LinkChip";
import { gridCount } from "./layouts/model";
import ReplayControls from "./replay/ReplayControls";
import { followerBadgeText, rewindBadgeText, rewindFollows, useReplay } from "./replay/store";

/** Per chart cell: the link chain (multi-chart grids), date ranges (focused chart) and Rewind controls. */
export default function CellOverlay() {
  const cell = useChartInstance();
  const ws = useWorkspace();
  const replay = useReplay();
  const ref = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState<number | null>(null);

  useLayoutEffect(() => {
    setIndex(cellIndexOf(ref.current));
  }, []);

  const multi = ws.grid ? gridCount(ws.grid.layout) > 1 : false;
  const replaying = replay != null && replay.cell === index && replay.symbol === cell?.symbol;
  // A linked cell replaying in lockstep: badge only (the Rewind bar lives on the replayed cell).
  const follows = replay != null && index != null && !!cell && rewindFollows(replay, index, cell.symbol);
  const badge = replaying ? rewindBadgeText(replay) : follows ? followerBadgeText(replay, index) : null;
  // The badge sits just left of the price axis; it re-renders with every replayed bar, so this keeps up.
  let axisW = 0;
  if (badge && cell) {
    try {
      axisW = cell.chart.priceScale("right").width();
    } catch {
      axisW = 0; // chart torn down mid-render
    }
  }

  return (
    <div ref={ref} className="lr-cell">
      {index != null && cell && (
        <>
          {multi && <LinkChip cell={index} />}
          {/* Always on screen while replayed prices show, apart from the controls, so the cell is never taken for live. */}
          {badge && (
            <span
              className="badge badge-accent lr-rewind-badge num"
              style={axisW > 0 ? ({ "--lr-axis-w": `${axisW}px` } as CSSProperties) : undefined}
            >
              <FIcon name="replay" size={13} />
              {badge}
            </span>
          )}
          {replaying ? <ReplayControls session={replay} /> : !follows && cell.active && <RangeBar cellIndex={index} />}
        </>
      )}
    </div>
  );
}
