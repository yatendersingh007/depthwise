"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useChartInstance } from "@/lib/chartPluginHost";
import { useWorkspace } from "@/lib/workspace";
import RangeBar from "./chart/RangeBar";
import { FIcon } from "./icons";
import { cellIndexOf } from "./layouts/cells";
import LinkChip from "./layouts/LinkChip";
import { gridCount } from "./layouts/model";
import { badgeTop } from "./replay/badge";
import ReplayControls from "./replay/ReplayControls";
import { followerBadgeText, rewindBadgeText, rewindFollows, useReplay } from "./replay/store";

/**
 * Moves the Rewind badge onto its own row under the OHLC and indicator legends whenever its resting
 * spot (top right, left of the price axis) would cover them, as in the cells of a 2x2 grid. It
 * publishes --lr-badge-top on the badge; narrow cells dock the badge at the bottom and ignore it.
 *
 * `layoutKey` changes whenever the badge itself moves or grows (its text, the price-axis width it
 * sits beside). A ResizeObserver only reports that a frame later, and the badge widens leftwards
 * under the legends when a follower's date arrives, so those changes re-dock synchronously in the
 * same commit instead: no task, nor frame, ever sees the badge on a legend. Legends mounting and
 * unmounting re-dock from the MutationObserver (a microtask), their resizes from the ResizeObserver.
 */
function useBadgeClearOfLegend(cellRef: RefObject<HTMLDivElement | null>, shown: boolean, layoutKey: string) {
  const badgeRef = useRef<HTMLSpanElement>(null);
  const placeRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const cellEl = cellRef.current;
    const wrap = cellEl?.parentElement;
    if (!shown || !cellEl || !wrap) return;
    const place = () => {
      const badge = badgeRef.current;
      if (!badge) return;
      const c = cellEl.getBoundingClientRect();
      const b = badge.getBoundingClientRect();
      const obstacles = Array.from(wrap.querySelectorAll<HTMLElement>(":scope > .legend, :scope > .ix-legend")).map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left - c.left, right: r.right - c.left, top: r.top - c.top, bottom: r.bottom - c.top };
      });
      const top = badgeTop({ left: b.left - c.left, right: b.right - c.left, height: b.height }, obstacles);
      badge.style.setProperty("--lr-badge-top", `${top}px`);
    };
    placeRef.current = place;
    const ro = new ResizeObserver(place);
    const watch = () => {
      ro.disconnect();
      ro.observe(wrap);
      if (badgeRef.current) ro.observe(badgeRef.current);
      wrap.querySelectorAll(":scope > .legend, :scope > .ix-legend").forEach((el) => ro.observe(el));
      place();
    };
    watch();
    // The legends mount and unmount on their own (loading, indicators added or removed).
    const mo = new MutationObserver(watch);
    mo.observe(wrap, { childList: true });
    return () => {
      placeRef.current = null;
      ro.disconnect();
      mo.disconnect();
    };
  }, [cellRef, shown]);
  // After the effect above on a mount (it has set placeRef), and alone on every later text or axis change.
  useLayoutEffect(() => {
    placeRef.current?.();
  }, [layoutKey]);
  return badgeRef;
}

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

  const badgeRef = useBadgeClearOfLegend(ref, badge != null, `${badge ?? ""}|${axisW}`);

  return (
    <div ref={ref} className="lr-cell">
      {index != null && cell && (
        <>
          {multi && <LinkChip cell={index} />}
          {/* Always on screen while replayed prices show, apart from the controls, so the cell is never taken for live. */}
          {badge && (
            <span
              ref={badgeRef}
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
