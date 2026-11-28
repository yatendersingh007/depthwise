"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AreaSeries,
  BaselineSeries,
  ColorType,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { downsample, valueAtOrBefore } from "@/lib/backtest";
import { formatPct, formatSignedMoney, formatTime } from "@/lib/format";
import type { EquityPoint, OpenTrade, Trade } from "@/lib/strategy/engine";
import { drawdownSeries } from "@/lib/strategy/metrics";
import { buildLogRows, rowAtTime, type LogRow } from "@/lib/strategy/tradelog";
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

/** A run drawn over this one for comparison (pinned "A"); forces the percent axis. */
export interface CompareLine {
  equity: EquityPoint[];
  capital: number;
  label: string;
}

interface Tip {
  x: number;
  y: number;
  /** Chart width, to flip the tip left of the cursor on the right half. */
  w: number;
  time: number;
  equity: number | null;
  drawdown: number | null;
  compare: number | null;
  row: LogRow | null;
}

/**
 * Equity curve (with buy & hold) above a drawdown pane, in currency or percent. Hovering shows the
 * value and the trade held (or last closed) at that time with its P&L and best/worst move; clicking
 * selects that trade and scrolls the price chart to it (strategy-28).
 */
export default function ResultChart({
  equity,
  benchmark,
  capital,
  label,
  trades,
  open,
  onPickTrade,
  compare,
}: {
  equity: EquityPoint[];
  benchmark: EquityPoint[];
  capital: number;
  label: string;
  trades?: readonly Trade[];
  open?: readonly OpenTrade[];
  onPickTrade?: (key: string) => void;
  compare?: CompareLine | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const series = useRef<{ equity: ISeriesApi<"Area">; hold: ISeriesApi<"Line">; pinned: ISeriesApi<"Line">; dd: ISeriesApi<"Baseline"> } | null>(null);
  const theme = useTheme();
  const [ownUnit, setUnitState] = useState<EquityUnit>(readUnit);
  const unit: EquityUnit = compare ? "percent" : ownUnit;
  const [tip, setTip] = useState<Tip | null>(null);
  const rows = useMemo(() => (trades ? buildLogRows([...trades], [...(open ?? [])]) : []), [trades, open]);
  // Full-resolution lines: drawn downsampled, but the hover reads these (see valueAtOrBefore).
  const equityLine = useMemo(() => inUnit(equity, capital, unit), [equity, capital, unit]);
  const holdLine = useMemo(() => inUnit(benchmark, capital, unit), [benchmark, capital, unit]);
  const pinnedLine = useMemo(() => (compare ? inUnit(compare.equity, compare.capital, "percent") : []), [compare]);
  const drawdownLine = useMemo(() => drawdownSeries(equity, capital), [equity, capital]);
  const latest = useRef({ rows, onPickTrade, equityLine, drawdownLine, pinnedLine });
  latest.current = { rows, onPickTrade, equityLine, drawdownLine, pinnedLine };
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
      layout: { fontSize: 11, attributionLogo: false },
      grid: { vertLines: { visible: false } },
      timeScale: { timeVisible: true, secondsVisible: false, minBarSpacing: 0.05 },
      handleScroll: false,
      handleScale: false,
    });
    const hold = chart.addSeries(LineSeries, { lineWidth: 1, title: "Buy & hold", priceLineVisible: false, crosshairMarkerVisible: false });
    const pinned = chart.addSeries(LineSeries, { lineWidth: 2, lineStyle: LineStyle.Dashed, title: "Pinned", priceLineVisible: false, lastValueVisible: false, visible: false });
    const eq = chart.addSeries(AreaSeries, { lineWidth: 2, title: "Equity", priceLineVisible: false });
    const dd = chart.addSeries(
      BaselineSeries,
      { baseValue: { type: "price", price: 0 }, lineWidth: 1, title: "Drawdown %", priceLineVisible: false, priceFormat: { type: "percent" } },
      1,
    );
    chart.panes()[1]?.setStretchFactor(0.35);
    chartRef.current = chart;
    series.current = { equity: eq, hold, pinned, dd };

    const onMove = (p: MouseEventParams<Time>) => {
      if (p.time == null || !p.point || p.point.x < 0 || p.point.y < 0) return setTip(null);
      const time = p.time as number;
      const l = latest.current;
      setTip({
        x: p.point.x,
        y: p.point.y,
        w: ref.current?.clientWidth ?? 0,
        time,
        equity: valueAtOrBefore(l.equityLine, time),
        drawdown: valueAtOrBefore(l.drawdownLine, time),
        compare: l.pinnedLine.length ? valueAtOrBefore(l.pinnedLine, time) : null,
        row: rowAtTime(l.rows, time),
      });
    };
    const onClick = (p: MouseEventParams<Time>) => {
      if (p.time == null) return;
      const row = rowAtTime(latest.current.rows, p.time as number);
      if (row) latest.current.onPickTrade?.(row.key);
    };
    chart.subscribeCrosshairMove(onMove);
    chart.subscribeClick(onClick);
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      chart.unsubscribeClick(onClick);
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
    s?.pinned.applyOptions({ color: C.data[2] ?? C.text });
    s?.equity.applyOptions({ lineColor: C.line, topColor: C.areaTop, bottomColor: C.areaBottom });
    s?.dd.applyOptions({ bottomLineColor: C.down, bottomFillColor1: C.downVol, bottomFillColor2: C.downVol, topLineColor: C.down, topFillColor1: C.downVol, topFillColor2: C.downVol });
  }, [theme]);

  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const format = unit === "percent" ? ({ type: "percent", precision: 2, minMove: 0.01 } as const) : ({ type: "price", precision: 2, minMove: 0.01 } as const);
    s.equity.applyOptions({ priceFormat: format });
    s.hold.applyOptions({ priceFormat: format });
    s.pinned.applyOptions({ priceFormat: format, visible: !!compare, title: compare?.label ?? "Pinned" });
    s.equity.setData(toLine(equityLine));
    s.hold.setData(toLine(holdLine));
    s.pinned.setData(compare ? toLine(pinnedLine) : []);
    s.dd.setData(toLine(drawdownLine));
    chartRef.current?.timeScale().fitContent();
  }, [equityLine, holdLine, pinnedLine, drawdownLine, compare, unit]);

  const fmt = (v: number | null) => (v == null ? "--" : unit === "percent" ? formatPct(v) : formatSignedMoney(v).replace(/^\+/, ""));
  const flip = tip ? tip.x > tip.w / 2 : false;

  return (
    <figure className="equity lab-chart" aria-label={`${label}, ${unit === "percent" ? "percent return" : "quote currency"}`}>
      <div ref={ref} className={`equity-chart ${onPickTrade ? "lab-pickable" : ""}`} onMouseLeave={() => setTip(null)} />
      {tip && (
        <div className="lab-eq-tip" style={{ left: flip ? undefined : tip.x + 14, right: flip ? tip.w - tip.x + 14 : undefined, top: Math.max(4, tip.y - 20) }} aria-hidden>
          <div className="lab-eq-tip-time">{formatTime(tip.time)}</div>
          <div>
            Equity <b className="num">{fmt(tip.equity)}</b>
          </div>
          {compare && (
            <div>
              {compare.label} <b className="num">{fmt(tip.compare)}</b>
            </div>
          )}
          {tip.drawdown != null && tip.drawdown < 0 && (
            <div>
              Below peak <b className="num down">{formatPct(tip.drawdown)}</b>
            </div>
          )}
          {tip.row && (
            <div className="lab-eq-tip-trade">
              <span>
                Trade #{tip.row.n} · {tip.row.side === "long" ? "Long" : "Short"} · {tip.row.open ? "open" : tip.row.exitTime > tip.time ? "held" : "last closed"}
              </span>
              <span className={`num ${tip.row.pnl > 0 ? "up" : tip.row.pnl < 0 ? "down" : ""}`}>
                {tip.row.pnl > 0 ? "▴ " : tip.row.pnl < 0 ? "▾ " : ""}
                {formatSignedMoney(tip.row.pnl)} ({formatPct(tip.row.pnlPct)})
              </span>
              <span className="num">
                Best {formatPct(tip.row.mfePct)} · worst {formatPct(tip.row.maePct)}
              </span>
              {onPickTrade && <em>Click to find it on the chart</em>}
            </div>
          )}
        </div>
      )}
      <figcaption className="equity-legend">
        <span className="swatch strategy" /> Equity <span className="swatch hold" /> Buy &amp; hold <span className="swatch lab-dd" /> Drawdown
        {compare && (
          <>
            <span className="swatch lab-pinned" /> {compare.label}
          </>
        )}
      </figcaption>
      {!compare && (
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
      )}
    </figure>
  );
}
