"use client";

import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { Layout } from "@/lib/types";
import { GRID_SHAPE, activeLayout, edgeAt, equalSizes, isEven, moveEdge, sizesFor, trackTemplate, updateLayout, type GridSizes } from "./model";
import { setLayouts, useLayouts } from "./store";

/** Arrow-key step, as a share of the grid. */
const KEY_STEP = 0.02;

type Axis = "cols" | "rows";

/**
 * Drag handles in the gaps of the chart grid (wide screens; phones and tablets stack the charts).
 * The track sizes are saved per grid in the active layout. Rendered inside the grid element by
 * page.tsx; it sets the grid's tracks itself, so page.tsx only places it.
 */
export default function GridResize({ layout }: { layout: Layout }) {
  const layouts = useLayouts();
  const ref = useRef<HTMLDivElement>(null);
  const saved = layouts ? sizesFor(activeLayout(layouts), layout) : equalSizes(layout);
  /** Sizes while a drag is in progress (saved on release). */
  const [live, setLive] = useState<GridSizes | null>(null);
  const sizes = live ?? saved;
  const shape = GRID_SHAPE[layout];

  // The grid element takes the sizes (styles.css applies them on wide screens only).
  const cols = trackTemplate(sizes.cols);
  const rows = trackTemplate(sizes.rows);
  const custom = !isEven(sizes);
  useLayoutEffect(() => {
    const grid = ref.current?.parentElement;
    if (!grid || !custom) return;
    grid.style.setProperty("--lr-cols", cols);
    grid.style.setProperty("--lr-rows", rows);
    grid.dataset.lrSized = "true";
    return () => {
      grid.style.removeProperty("--lr-cols");
      grid.style.removeProperty("--lr-rows");
      delete grid.dataset.lrSized;
    };
  }, [cols, rows, custom]);

  const save = (next: GridSizes) => {
    setLive(null);
    setLayouts((s) => {
      const a = activeLayout(s);
      const sizesByGrid = { ...a.sizes };
      if (isEven(next)) delete sizesByGrid[layout];
      else sizesByGrid[layout] = next;
      return updateLayout(s, a.id, { sizes: sizesByGrid }, Date.now());
    });
  };

  const withEdge = (base: GridSizes, axis: Axis, edge: number, at: number): GridSizes => ({ ...base, [axis]: moveEdge(base[axis], edge, at) });

  /** Share of the grid at a pointer position, measured along `axis` (gaps taken out, as the grid does). */
  const shareAt = (axis: Axis, e: { clientX: number; clientY: number }) => {
    const grid = ref.current?.parentElement;
    if (!grid) return null;
    const r = grid.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    const n = shape[axis];
    const total = (axis === "cols" ? r.width : r.height) - gap * (n - 1);
    const pos = axis === "cols" ? e.clientX - r.left : e.clientY - r.top;
    return total > 0 ? { pos, gap, total } : null;
  };

  const handles: { axis: Axis; edge: number }[] = [
    ...Array.from({ length: shape.cols - 1 }, (_, i) => ({ axis: "cols" as const, edge: i + 1 })),
    ...Array.from({ length: shape.rows - 1 }, (_, i) => ({ axis: "rows" as const, edge: i + 1 })),
  ];
  if (handles.length === 0) return <div ref={ref} hidden />;

  return (
    <div ref={ref} className="lr-splits">
      {handles.map(({ axis, edge }) => (
        <Splitter
          key={`${axis}${edge}`}
          axis={axis}
          edge={edge}
          count={shape[axis]}
          at={edgeAt(sizes[axis], edge)}
          onDrag={(e) => {
            const m = shareAt(axis, e);
            // The handle sits centered on the gap: the edge is half a gap before the pointer.
            if (m) setLive(withEdge(live ?? saved, axis, edge, (m.pos - m.gap * (edge - 0.5)) / m.total));
          }}
          onDrop={() => live && save(live)}
          onStep={(delta) => save(withEdge(saved, axis, edge, edgeAt(saved[axis], edge) + delta))}
          onReset={() => save({ ...saved, [axis]: equalSizes(layout)[axis] })}
        />
      ))}
    </div>
  );
}

function Splitter({
  axis,
  edge,
  count,
  at,
  onDrag,
  onDrop,
  onStep,
  onReset,
}: {
  axis: Axis;
  edge: number;
  count: number;
  at: number;
  onDrag: (e: { clientX: number; clientY: number }) => void;
  onDrop: () => void;
  onStep: (delta: number) => void;
  onReset: () => void;
}) {
  const dragging = useRef(false);
  const vertical = axis === "cols";
  // Centered on the gap after track `edge - 1`: share of the tracks plus the gaps before it.
  const pos = `calc((100% - ${count - 1} * var(--gap-shell)) * ${at.toFixed(5)} + ${edge - 1} * var(--gap-shell))`;

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragging.current = true;
    e.currentTarget.dataset.dragging = "true";
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging.current) onDrag(e);
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    delete e.currentTarget.dataset.dragging;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    onDrop();
  };
  const key = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const back = vertical ? "ArrowLeft" : "ArrowUp";
    const fwd = vertical ? "ArrowRight" : "ArrowDown";
    const stepBy = e.shiftKey ? KEY_STEP * 4 : KEY_STEP;
    if (e.key === back) onStep(-stepBy);
    else if (e.key === fwd) onStep(stepBy);
    else if (e.key === "Home" || e.key === "Enter") onReset();
    else return;
    e.preventDefault();
  };

  const label = vertical ? `Resize charts: edge between column ${edge} and ${edge + 1}` : `Resize charts: edge between row ${edge} and ${edge + 1}`;
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(at * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      title="Drag to resize · double-click to even out"
      className={`lr-split ${vertical ? "col" : "row"}`}
      style={vertical ? { left: pos } : { top: pos }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={onReset}
      onKeyDown={key}
    />
  );
}
