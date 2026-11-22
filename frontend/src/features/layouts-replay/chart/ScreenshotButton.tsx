"use client";

import { useEffect, useRef, useState } from "react";
import { menuKeys } from "@/lib/a11y";
import { useWorkspace } from "@/lib/workspace";
import { FIcon } from "../icons";
import { chartCells } from "../layouts/cells";
import { gridCount } from "../layouts/model";
import { currentLayout } from "../layouts/store";
import { useDismiss } from "../ui";
import { captureFileName, layoutCapturePrefix } from "./caption";
import { barsToCsv, downloadText, visibleBars } from "./csv";
import { composeShots, copyPng, downloadPng, type Shot } from "./screenshot";

/** Top-bar camera: the focused chart (or the whole grid) as a PNG, downloaded or copied. */
export default function ScreenshotButton() {
  const ws = useWorkspace();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const triggerRef = useRef<HTMLButtonElement>(null);
  // The trigger is disabled while a capture runs, so focus returns to it once it is enabled again.
  const refocus = useRef(false);
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    triggerRef.current?.focus();
  }, [busy]);
  const handle = ws.chart;
  const multi = ws.grid ? gridCount(ws.grid.layout) > 1 : false;

  const focusedShot = (): Shot[] => (handle ? [{ chart: handle.chart, symbol: handle.symbol, interval: handle.interval, candles: handle.candles }] : []);

  const layoutShots = (): Shot[] => {
    const grid = document.getElementById("charts")?.getBoundingClientRect();
    if (!grid) return [];
    return [...chartCells().values()]
      .sort((a, b) => a.index - b.index)
      .map((c) => {
        const r = c.container.getBoundingClientRect();
        return { chart: c.chart, symbol: c.symbol, interval: c.interval, candles: c.candles, rect: { x: r.left - grid.left, y: r.top - grid.top, width: r.width, height: r.height } };
      });
  };

  const run = async (what: "download" | "copy", scope: "chart" | "layout") => {
    setOpen(false);
    triggerRef.current?.focus();
    const shots = scope === "chart" ? focusedShot() : layoutShots();
    if (shots.length === 0) {
      ws.notify({ kind: "error", title: "Screenshot", body: "The chart is still loading. Try again in a moment." });
      return;
    }
    setBusy(true);
    try {
      const canvas = composeShots(shots);
      if (what === "copy") {
        await copyPng(canvas);
        ws.notify({ kind: "fill", title: "Chart image copied", body: "Paste it anywhere that accepts images." });
      } else {
        await downloadPng(canvas, scope === "chart" ? `${shots[0].symbol}_${shots[0].interval}` : layoutCapturePrefix(currentLayout()?.name));
      }
    } catch (err) {
      ws.notify({ kind: "error", title: "Screenshot failed", body: err instanceof Error ? err.message : String(err) });
    } finally {
      refocus.current = true;
      setBusy(false);
    }
  };

  /** The bars on screen (replayed ones during Rewind) as a CSV file. */
  const exportCsv = () => {
    setOpen(false);
    triggerRef.current?.focus();
    if (!handle) return;
    let range: { from: number; to: number } | null = null;
    try {
      range = handle.chart.timeScale().getVisibleLogicalRange();
    } catch {
      range = null;
    }
    const bars = visibleBars(handle.candles(), range);
    if (bars.length === 0) {
      ws.notify({ kind: "error", title: "Nothing to export", body: "No bars are on screen yet. Try again once the chart has loaded." });
      return;
    }
    downloadText(barsToCsv(bars), `${captureFileName(`${handle.symbol}_${handle.interval}_bars`, Date.now())}.csv`);
    ws.notify({ kind: "fill", title: "Bars exported", body: `${bars.length} ${handle.interval} bar${bars.length === 1 ? "" : "s"} of ${handle.symbol}, times in UTC.` });
  };

  return (
    <div className="lr-menu" ref={ref}>
      <button
        ref={triggerRef}
        className="icon-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Chart image or bar export"
        title="Screenshot or export bars"
        disabled={busy || !handle}
        onClick={() => setOpen((o) => !o)}
      >
        <FIcon name="camera" />
      </button>
      {open && (
        <div className="dropdown lr-shot-pop" role="menu" aria-label="Screenshot" onKeyDown={menuKeys}>
          <button role="menuitem" className="menu-row" onClick={() => void run("download", "chart")} autoFocus>
            <FIcon name="download" size={16} /> Download chart image
          </button>
          <button role="menuitem" className="menu-row" onClick={() => void run("copy", "chart")}>
            <FIcon name="copy" size={16} /> Copy chart image
          </button>
          {multi && (
            <button role="menuitem" className="menu-row" onClick={() => void run("download", "layout")}>
              <FIcon name="grid" size={16} /> Download whole layout
            </button>
          )}
          <button role="menuitem" className="menu-row" onClick={exportCsv} title="Open, high, low, close and volume of the bars on screen">
            <FIcon name="table" size={16} /> Export visible bars (CSV)
          </button>
        </div>
      )}
    </div>
  );
}
