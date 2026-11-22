"use client";

import { useEffect, useReducer, useRef, useState, type PointerEvent } from "react";
import type { Logical } from "lightweight-charts";
import { useChartInstance } from "@/lib/chartPluginHost";
import { formatPct } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
import { Icon } from "@/components/shell/Icon";
import { AI_RANGE_KEY, isRangeToolChord } from "./keys";
import { QUICK_RANGE_BARS, requestPrompt, selectLastBars, selectRange, setSelecting, setSelection, useCopilotStore } from "./store";
import { DESCRIBE_PROMPT, EXPLAIN_PROMPT } from "./suggestions";
import styles from "./ai.module.css";

export const AI_TAB_ID = "ai-copilot";
export { DESCRIBE_PROMPT, EXPLAIN_PROMPT };

/**
 * Rail button that arms the "Explain selection" range tool (Alt+Q, ignored while typing). Esc while
 * the tool is armed cancels it and is taken before the drawing tools see it (capture phase), so the
 * same press does not also reset the drawing tool.
 */
export function RangeTool() {
  const { selecting } = useCopilotStore();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selecting && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        setSelecting(false);
        return;
      }
      if (isRangeToolChord(e)) {
        e.preventDefault();
        setSelecting(!selecting);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selecting]);

  return (
    <button
      className="rail-btn"
      aria-pressed={selecting}
      aria-label={`Explain selection: pick a chart range for the AI analyst (${AI_RANGE_KEY.label})`}
      aria-keyshortcuts={AI_RANGE_KEY.label}
      title={`Explain selection (${AI_RANGE_KEY.label})`}
      onClick={() => setSelecting(!selecting)}
    >
      <Icon name="range" />
    </button>
  );
}

/** Pixel span of bars i0..i1 including half a bar either side, or null when off-screen. */
function bandFor(chart: ReturnType<typeof useChartInstance>, from: number, to: number) {
  if (!chart) return null;
  const ts = chart.chart.timeScale();
  const half = ts.options().barSpacing / 2;
  const candles = chart.candles();
  const index = (time: number) => candles.findIndex((c) => c.time === time);
  const x = (time: number) => {
    const i = index(time);
    return i < 0 ? null : ts.logicalToCoordinate(i as Logical);
  };
  const x0 = x(from);
  const x1 = x(to);
  if (x0 == null || x1 == null) return null;
  return { left: Math.min(x0, x1) - half, width: Math.abs(x1 - x0) + 2 * half };
}

/**
 * Chart overlay for the focused cell: captures a drag while the tool is armed, then shows the
 * selected band with quick actions. The band follows scrolling and zooming.
 */
export function RangeSelectOverlay() {
  const cell = useChartInstance();
  const ws = useWorkspace();
  const { selecting, selection } = useCopilotStore();
  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const captureRef = useRef<HTMLDivElement>(null);

  const chart = cell?.chart;
  useEffect(() => {
    if (!chart) return;
    const ts = chart.timeScale();
    ts.subscribeVisibleLogicalRangeChange(rerender);
    return () => ts.unsubscribeVisibleLogicalRangeChange(rerender);
  }, [chart]);

  useEffect(() => {
    if (!selecting) setDrag(null);
  }, [selecting]);

  if (!cell?.active) return null;
  const matches = selection && selection.symbol === cell.symbol && selection.interval === cell.interval;

  const localX = (e: PointerEvent) => e.clientX - (captureRef.current?.getBoundingClientRect().left ?? 0);
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const x = localX(e);
    setDrag({ x0: x, x1: x });
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag) setDrag({ ...drag, x1: localX(e) });
  };
  const onUp = () => {
    if (!drag) return;
    const ts = cell.chart.timeScale();
    const l0 = ts.coordinateToLogical(drag.x0);
    const l1 = ts.coordinateToLogical(drag.x1);
    setDrag(null);
    if (l0 == null || l1 == null) return;
    const picked = selectRange(cell.candles(), l0, l1, cell.symbol, cell.interval);
    if (picked) {
      setSelection(picked);
      ws.openSidebarTab(AI_TAB_ID);
    } else ws.notify({ kind: "error", title: "Range too short", body: "Drag across at least two bars." });
  };

  const pickLast = (n: number) => {
    const picked = selectLastBars(cell.candles(), n, cell.symbol, cell.interval);
    if (picked) {
      setSelection(picked);
      ws.openSidebarTab(AI_TAB_ID);
    } else ws.notify({ kind: "error", title: "Not enough bars", body: "Wait for the chart to load, then try again." });
  };

  const band = matches && !selecting ? bandFor(cell, selection.from, selection.to) : null;
  const ask = (prompt: string) => {
    requestPrompt(prompt);
    ws.openSidebarTab(AI_TAB_ID);
  };

  return (
    <>
      {selecting && (
        <div
          ref={captureRef}
          className={styles.capture}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={() => setDrag(null)}
          aria-hidden
        >
          {drag && <div className={`${styles.band} ${styles.draft}`} style={{ left: Math.min(drag.x0, drag.x1), width: Math.abs(drag.x1 - drag.x0) }} />}
        </div>
      )}
      {selecting && !drag && (
        <div className={`chart-hint selection ${styles.rangeHint} ${styles.pickHint}`} role="group" aria-label="Select a range to analyze">
          <span>Drag across the bars, or pick</span>
          {QUICK_RANGE_BARS.map((n, i) => (
            <button key={n} autoFocus={i === 0} className="hint-btn neutral" onClick={() => pickLast(n)} aria-label={`Select the last ${n} bars`}>
              Last {n}
            </button>
          ))}
          <span>· Esc to cancel</span>
        </div>
      )}
      {band && <div className={styles.band} style={band} />}
      {matches && !selecting && (
        <div className={`chart-hint selection ${styles.rangeHint}`} role="group" aria-label="Selected range">
          <span className={styles.rangeStat}>
            <b className="num">{selection.bars}</b> bars{" "}
            <b className={styles.change}>
              <Icon name={selection.changePct > 0 ? "arrowUp" : selection.changePct < 0 ? "arrowDown" : "flat"} size={10} />
              <span className="num">{formatPct(selection.changePct)}</span>
            </b>
          </span>
          <button className="hint-btn neutral" onClick={() => ask(EXPLAIN_PROMPT)}>
            <Icon name="analyst" size={14} /> Explain selection
          </button>
          <button className="hint-btn neutral" onClick={() => ask(DESCRIBE_PROMPT)}>
            Describe
          </button>
          <button className="hint-btn" onClick={() => setSelection(null)} aria-label="Clear selected range">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
    </>
  );
}
