"use client";

import { useEffect, useRef, useState } from "react";
import { menuKeys } from "@/lib/a11y";
import { useWorkspace } from "@/lib/workspace";
import { FIcon } from "../icons";
import { chartCells } from "../layouts/cells";
import { gridCount } from "../layouts/model";
import { useDismiss } from "../ui";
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
        await downloadPng(canvas, scope === "chart" ? `${shots[0].symbol}_${shots[0].interval}` : "TradeView_layout");
      }
    } catch (err) {
      ws.notify({ kind: "error", title: "Screenshot failed", body: err instanceof Error ? err.message : String(err) });
    } finally {
      refocus.current = true;
      setBusy(false);
    }
  };

  return (
    <div className="lr-menu" ref={ref}>
      <button
        ref={triggerRef}
        className="icon-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Take a chart screenshot"
        title="Screenshot"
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
        </div>
      )}
    </div>
  );
}
