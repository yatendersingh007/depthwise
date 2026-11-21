"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useChartInstance } from "@/lib/chartPluginHost";
import { useWorkspace } from "@/lib/workspace";
import RangeBar from "./chart/RangeBar";
import { cellIndexOf } from "./layouts/cells";
import LinkChip from "./layouts/LinkChip";
import { gridCount } from "./layouts/model";
import ReplayControls from "./replay/ReplayControls";
import { useReplay } from "./replay/store";

/** Per chart cell: the link chain (multi-chart grids), date ranges (focused chart) and replay controls. */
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

  return (
    <div ref={ref} className="lr-cell">
      {index != null && cell && (
        <>
          {multi && <LinkChip cell={index} />}
          {replaying ? <ReplayControls session={replay} /> : cell.active && <RangeBar />}
        </>
      )}
    </div>
  );
}
