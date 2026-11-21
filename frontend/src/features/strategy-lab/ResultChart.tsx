"use client";

import { useEffect, useRef, useState } from "react";
import { AreaSeries, BaselineSeries, ColorType, LineSeries, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { downsample } from "@/lib/backtest";
import type { EquityPoint } from "@/lib/strategy/engine";
import { drawdownSeries } from "@/lib/strategy/metrics";
import { chartPalette, useTheme } from "@/lib/theme";
import { Seg } from "./fields";

const MAX_POINTS = 2000;
const toLine = (pts: EquityPoint[]) => downsample(pts, MAX_POINTS).map((p) => ({ time: p.time as UTCTimestamp, value: p.value }));

export type EquityUnit = "amount" | "percent";

/** Equity in quote currency, or as percent return on the starting capital. */
export const inUnit = (pts: EquityPoint[], capital: number, unit: EquityUnit): EquityPoint[] =>
  unit === "amount" || !(capital > 0) ? pts : pts.map((p) => ({ time: p.time, value: (p.value / capital - 1) * 100 }));

const UNIT_KEY = "tradeview:strategy-lab-equity-unit";
const readUnit = (): EquityUnit => {
  try {
    return localStorage.getItem(UNIT_KEY) === "percent" ? "percent" : "amount";
  } catch {
    return "amount";
  }
};

/** Equity curve (with buy & hold) above a drawdown pane, in currency or percent. */
export default function ResultChart({ equity, benchmark, capital, label }: { equity: EquityPoint[]; benchmark: EquityPoint[]; capital: number; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const series = useRef<{ equity: ISeriesApi<"Area">; hold: ISeriesApi<"Line">; dd: ISeriesApi<"Baseline"> } | null>(null);
  const theme = useTheme();
  const [unit, setUnitState] = useState<EquityUnit>(readUnit);
  const setUnit = (u: EquityUnit) => {
    setUnitState(u);
    try {
      localStorage.setItem(UNIT_KEY, u);
    } catch {
      // Private mode: the choice just isn't remembered.
    }
  };

  useEffect(() => {
    const chart = createChart(ref.current!, {
      autoSize: true,
      layout: { fontSize: 11, attributionLogo: true },
      grid: { vertLines: { visible: false } },
      timeScale: { timeVisible: true, secondsVisible: false, minBarSpacing: 0.05 },
      handleScroll: false,
      handleScale: false,
    });
    const hold = chart.addSeries(LineSeries, { lineWidth: 1, title: "Buy & hold", priceLineVisible: false, crosshairMarkerVisible: false });
    const eq = chart.addSeries(AreaSeries, { lineWidth: 2, title: "Equity", priceLineVisible: false });
    const dd = chart.addSeries(
      BaselineSeries,
      { baseValue: { type: "price", price: 0 }, lineWidth: 1, title: "Drawdown %", priceLineVisible: false, priceFormat: { type: "percent" } },
      1,
    );
    chart.panes()[1]?.setStretchFactor(0.35);
    chartRef.current = chart;
    series.current = { equity: eq, hold, dd };
    return () => {
      chart.remove();
      chartRef.current = null;
      series.current = null;
    };
  }, []);

  useEffect(() => {
    const C = chartPalette();
    chartRef.current?.applyOptions({
      layout: { background: { type: ColorType.Solid, color: C.bg }, textColor: C.text, fontFamily: C.fontFamily, panes: { separatorColor: C.border, separatorHoverColor: C.separatorHover } },
      grid: { horzLines: { color: C.grid } },
      rightPriceScale: { borderColor: C.border },
      timeScale: { borderColor: C.border },
    });
    const s = series.current;
    s?.hold.applyOptions({ color: C.muted });
    s?.equity.applyOptions({ lineColor: C.line, topColor: C.areaTop, bottomColor: C.areaBottom });
    s?.dd.applyOptions({ bottomLineColor: C.down, bottomFillColor1: C.downVol, bottomFillColor2: C.downVol, topLineColor: C.down, topFillColor1: C.downVol, topFillColor2: C.downVol });
  }, [theme]);

  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const format = unit === "percent" ? ({ type: "percent", precision: 2, minMove: 0.01 } as const) : ({ type: "price", precision: 2, minMove: 0.01 } as const);
    s.equity.applyOptions({ priceFormat: format });
    s.hold.applyOptions({ priceFormat: format });
    s.equity.setData(toLine(inUnit(equity, capital, unit)));
    s.hold.setData(toLine(inUnit(benchmark, capital, unit)));
    s.dd.setData(toLine(drawdownSeries(equity, capital)));
    chartRef.current?.timeScale().fitContent();
  }, [equity, benchmark, capital, unit]);

  return (
    <figure className="equity lab-chart" aria-label={`${label}, ${unit === "percent" ? "percent return" : "quote currency"}`}>
      <div ref={ref} className="equity-chart" />
      <figcaption className="equity-legend">
        <span className="swatch strategy" /> Equity <span className="swatch hold" /> Buy &amp; hold <span className="swatch lab-dd" /> Drawdown
      </figcaption>
      <div className="lab-chart-unit">
        <Seg
          label="Equity axis unit"
          value={unit}
          options={[
            { value: "amount", label: "Amount" },
            { value: "percent", label: "Percent" },
          ]}
          onChange={setUnit}
        />
      </div>
    </figure>
  );
}
