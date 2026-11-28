"use client";

import { isChartsOnly } from "@/lib/markets";
import { useEffect, useRef, useState } from "react";
import type { MouseEventParams, Time } from "lightweight-charts";
import { cellFor, cellRewound } from "@/features/drawings/cell";
import { useDrawings } from "@/features/drawings/store";
import { useReplay } from "@/features/layouts-replay/replay/store";
import { useChartInstance } from "@/lib/chartPluginHost";
import { formatPrice } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
import { AlertIcon } from "./icons";
import { alertLevel, PRICE_ALERT_SHEET_ID, type PriceAlertDraft } from "./level";
import { bellPlacement } from "./scaleBell";
import s from "./alerts.module.css";

/** On touch screens the bell stays this long after the finger lifts, so it can be tapped. */
const TOUCH_LINGER_MS = 4000;
/**
 * With a mouse the bell stays this long after the pointer leaves the price pane (or the bell): the bell sits
 * at the pane's edge, so a quick move toward it can land on the price labels beyond it, and hiding at once
 * left nothing to come back to. Moving back onto the pane or the bell inside this time keeps it.
 */
const HIDE_DELAY_MS = 350;

function useCoarsePointer() {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(pointer: coarse)");
    const update = () => setCoarse(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  return coarse;
}

/**
 * Our bell quick action on the price scale's edge: it follows the crosshair over the price pane
 * and, clicked, opens the new-price-alert sheet at that price (tick-rounded). Keyboard users get
 * it at the last price while the chart cell has focus (Tab reaches it); on touch it stays a few
 * seconds after a tap. Registered as a chart overlay, so the chart itself is not edited.
 */
export default function PriceScaleBell() {
  const inst = useChartInstance();
  const ws = useWorkspace();
  const { tool } = useDrawings();
  const replay = useReplay();
  const coarse = useCoarsePointer();
  const [hover, setHover] = useState<{ y: number; price: number } | null>(null);
  const [focusWithin, setFocusWithin] = useState(false);
  const [, setTick] = useState(0);
  const overBell = useRef(false);
  const linger = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const chart = inst?.chart;
  const series = inst?.mainSeries;

  useEffect(() => {
    if (!chart || !series) return;
    const onMove = (p: MouseEventParams<Time>) => {
      clearTimeout(linger.current);
      const price = p.point && (p.paneIndex ?? 0) === 0 ? series.coordinateToPrice(p.point.y) : null;
      if (p.point && price != null && price > 0) {
        setHover({ y: p.point.y, price });
        return;
      }
      if (overBell.current) return; // the pointer went onto the bell itself
      linger.current = setTimeout(() => setHover(null), coarse ? TOUCH_LINGER_MS : HIDE_DELAY_MS);
    };
    // A touch screen has no hover and a plain tap does not move the crosshair: a tap on the price pane
    // shows the bell at that price too (then it lingers, as after a long press).
    const onTap = (p: MouseEventParams<Time>) => {
      if (!coarse || !p.point || (p.paneIndex ?? 0) !== 0) return;
      const price = series.coordinateToPrice(p.point.y);
      if (price == null || price <= 0) return;
      clearTimeout(linger.current);
      setHover({ y: p.point.y, price });
      linger.current = setTimeout(() => setHover(null), TOUCH_LINGER_MS);
    };
    chart.subscribeCrosshairMove(onMove);
    chart.subscribeClick(onTap);
    return () => {
      clearTimeout(linger.current);
      try {
        chart.unsubscribeCrosshairMove(onMove);
        chart.unsubscribeClick(onTap);
      } catch {}
    };
  }, [chart, series, coarse]);

  // Keyboard: while the chart cell (or the bell) has focus, show it at the last price.
  useEffect(() => {
    if (!chart) return;
    const host = chart.chartElement().closest<HTMLElement>("[tabindex]") ?? chart.chartElement().parentElement;
    if (!host) return;
    const onIn = () => setFocusWithin(true);
    const onOut = (e: FocusEvent) => {
      if (!host.contains(e.relatedTarget as Node | null)) setFocusWithin(false);
    };
    host.addEventListener("focusin", onIn);
    host.addEventListener("focusout", onOut);
    return () => {
      host.removeEventListener("focusin", onIn);
      host.removeEventListener("focusout", onOut);
    };
  }, [chart]);

  // The last price moves: re-place a keyboard-shown bell now and then.
  useEffect(() => {
    if (!focusWithin || hover) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 2000);
    return () => window.clearInterval(id);
  }, [focusWithin, hover]);

  if (!inst || !chart || !series) return null;
  // Indian (charts-only) markets take no alerts.
  if (isChartsOnly(inst.symbol)) return null;
  if (tool !== "cursor" || cellRewound(replay, chart.chartElement(), inst.symbol)) return null;

  const bars = inst.candles();
  const last = bars[bars.length - 1]?.close ?? null;
  let place: ReturnType<typeof bellPlacement>;
  try {
    place = bellPlacement({
      hover,
      last,
      lastY: last != null ? series.priceToCoordinate(last) : null,
      plotWidth: chart.timeScale().width(),
      paneHeight: chart.panes()[0]?.getHeight() ?? 0,
      size: coarse ? 32 : 22,
    });
  } catch {
    return null; // the chart is being torn down
  }
  if (!place) return null;
  const visible = hover != null || focusWithin;
  const level = alertLevel(inst.symbol, place.price);

  const open = () => {
    const cell = cellFor(chart);
    if (cell.openAlert) {
      cell.openAlert(level);
      return;
    }
    ws.openOverlay(PRICE_ALERT_SHEET_ID, { symbol: inst.symbol, interval: inst.interval, price: level, refPrice: last ?? level } satisfies PriceAlertDraft);
  };

  const label = `Set an alert at ${formatPrice(level)}`;
  return (
    <button
      type="button"
      className={`${s.scaleBell} ${visible ? s.scaleBellOn : ""}`}
      style={{ left: place.x, top: place.y }}
      aria-label={label}
      title={label}
      onPointerEnter={() => {
        overBell.current = true;
      }}
      onPointerLeave={() => {
        overBell.current = false;
        // Off the bell and not back on the pane (its crosshair move would cancel this): let it go after the delay.
        if (!coarse) {
          clearTimeout(linger.current);
          linger.current = setTimeout(() => setHover(null), HIDE_DELAY_MS);
        }
      }}
      onClick={open}
      onKeyDown={(e) => {
        // Enter and Space activate the bell only; every other key (Alt+K, drawing keys) still reaches the chart shortcuts.
        if (e.key === "Enter" || e.key === " ") e.stopPropagation();
      }}
    >
      <AlertIcon name="bell" size={coarse ? 16 : 13} />
    </button>
  );
}
