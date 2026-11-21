"use client";

import { useEffect, useRef } from "react";
import { useCanvasModes } from "@/lib/canvasModes";
import { useChartInstance } from "@/lib/chartPluginHost";
import { volumeProfile } from "@/lib/indicators";
import { chartPalette } from "@/lib/theme";
import { safely } from "./safely";
import { VolumeProfilePrimitive } from "./volumeProfilePrimitive";

/** Live bars refresh the profile at most this often. */
const REFRESH_MS = 1000;

/**
 * Visible-range volume profiles: one series primitive per visible "vp"
 * instance on this chart, recomputed when the visible range or data changes.
 */
export default function VolumeProfileLayer() {
  const cell = useChartInstance();
  const candlesRef = useRef(cell?.candles);
  candlesRef.current = cell?.candles;

  const chart = cell?.chart;
  const series = cell?.mainSeries;
  const hiddenAll = useCanvasModes().hidden.indicators;
  const profiles = hiddenAll ? [] : (cell?.indicators ?? []).filter((i) => i.type === "vp" && i.visible);
  // A stable key so the effect re-runs only when a profile's settings change.
  const key = JSON.stringify(profiles.map((i) => [i.id, i.params, i.color]));
  const theme = cell?.theme;
  const dataVersion = cell?.dataVersion;

  useEffect(() => {
    if (!chart || !series || profiles.length === 0) return;
    const layers = profiles.map((inst) => {
      const primitive = new VolumeProfilePrimitive();
      series.attachPrimitive(primitive);
      return { inst, primitive };
    });

    let frame = 0;
    const recompute = () => {
      frame = 0;
      const candles = candlesRef.current?.() ?? [];
      const range = chart.timeScale().getVisibleLogicalRange();
      const from = range ? Math.max(0, Math.ceil(range.from)) : 0;
      const to = range ? Math.min(candles.length - 1, Math.floor(range.to)) : candles.length - 1;
      const visible = to >= from ? candles.slice(from, to + 1) : [];
      const palette = chartPalette();
      for (const { inst, primitive } of layers) {
        const p = inst.params;
        primitive.setData(volumeProfile(visible, Number(p.rows), Number(p.valueArea) / 100), {
          color: inst.color,
          widthRatio: Number(p.width) / 100,
          labelText: palette.onColor,
        });
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(recompute);
    };
    recompute();
    chart.timeScale().subscribeVisibleLogicalRangeChange(schedule);
    const timer = window.setInterval(schedule, REFRESH_MS);
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(timer);
      safely(() => chart.timeScale().unsubscribeVisibleLogicalRangeChange(schedule));
      for (const { primitive } of layers) safely(() => series.detachPrimitive(primitive));
    };
    // `profiles` is read through `key` (same settings, same profiles).
  }, [chart, series, key, theme, dataVersion]);

  return null;
}
