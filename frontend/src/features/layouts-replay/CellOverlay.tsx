"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useChartInstance } from "@/lib/chartPluginHost";
import { useWorkspace } from "@/lib/workspace";
import RangeBar from "./chart/RangeBar";
import { FIcon } from "./icons";
import { cellIndexOf } from "./layouts/cells";
import LinkChip from "./layouts/LinkChip";
import { gridCount } from "./layouts/model";
import ReplayControls from "./replay/ReplayControls";
import { rewindBadgeText, useReplay } from "./replay/store";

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
  const badge = replaying ? rewindBadgeText(replay) : null;

  return (
    <div ref={ref} className="lr-cell">
      {index != null && cell && (
        <>
          {multi && <LinkChip cell={index} />}
          {/* Always on screen while replayed prices show, apart from the controls, so the cell is never taken for live. */}
          {badge && (
            <span className="badge badge-accent lr-rewind-badge num" data-multi={multi || undefined}>
              <FIcon name="replay" size={13} />
              {badge}
            </span>
          )}
          {replaying ? <ReplayControls session={replay} /> : cell.active && <RangeBar />}
        </>
      )}
    </div>
  );
}
