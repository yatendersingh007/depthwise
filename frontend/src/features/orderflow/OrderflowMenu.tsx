"use client";

import { CHARTS_ONLY_NOTE, isChartsOnly } from "@/lib/markets";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/shell/Icon";
import { useWorkspace } from "@/lib/workspace";
import { footprintFeeds, heatmapFeeds } from "./feeds";
import { updateSettings, useOrderflowSettings, type FootprintMode } from "./settings";
import { footprintStatus, heatmapStatus, type LayerStatus } from "./status";
import { useFeed } from "./useFeed";

export const DOM_TAB_ID = "orderflow-dom";

const FOOTPRINT_MODES: { value: FootprintMode; label: string; hint: string }[] = [
  { value: "off", label: "Off", hint: "No footprint" },
  { value: "auto", label: "Auto", hint: "Footprint cells appear when you zoom in" },
  { value: "on", label: "Chart", hint: "Footprint chart: bid × ask per price, bars widened to fit" },
];

function Switch({ checked, onChange, label, children }: { checked: boolean; onChange(v: boolean): void; label: string; children?: ReactNode }) {
  return (
    <div className="of-row">
      <div className="of-row-text">
        <span className="of-row-label">{label}</span>
        {children}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} className="of-switch" onClick={() => onChange(!checked)}>
        <span className="of-switch-knob" />
      </button>
    </div>
  );
}

function StatusLine({ status, onRetry }: { status: LayerStatus; onRetry?: () => void }) {
  return (
    <span className={`of-status-line of-${status.tone}`}>
      {status.tone === "loading" && <span className="skeleton of-dot" aria-hidden />}
      {status.text}
      {status.tone === "error" && onRetry && (
        <button type="button" className="link-btn" onClick={onRetry}>
          Retry
        </button>
      )}
    </span>
  );
}

/** Top-bar "Order flow" button: toggles the chart layers and opens the DOM ladder. */
export default function OrderflowMenu() {
  const ws = useWorkspace();
  const s = useOrderflowSettings();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  // Status only while the menu is open, so a closed menu holds no stream.
  // Indian (charts-only) markets have no order-flow data: the menu says so instead.
  const indian = isChartsOnly(ws.symbol);
  const heatmap = useFeed(heatmapFeeds, open && !indian && s.heatmap ? ws.symbol : null);
  const trades = useFeed(footprintFeeds, open && !indian && (s.footprint !== "off" || s.bubbles) ? ws.symbol : null);
  const active = [s.heatmap, s.footprint !== "off", s.cvd, s.bubbles].filter(Boolean).length;

  return (
    <div className="of-menu-anchor" ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        className={`pill-btn of-trigger${active ? " on" : ""}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        title="Order-flow layers: depth heatmap, footprint, CVD, large trades"
      >
        Order flow
        {active > 0 && <span className="count accent">{active}</span>}
        <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
      </button>
      {open && indian && (
        <div className="dropdown of-menu" id={panelId} role="group" aria-label={`Order flow for ${ws.symbol}`}>
          <div className="search-section of-section">Chart layers · {ws.symbol}</div>
          <p className="of-hint" role="note" data-testid="orderflow-charts-only">
            {CHARTS_ONLY_NOTE}. Order flow needs a trade tape, which Indian markets here don&apos;t have.
          </p>
        </div>
      )}
      {open && !indian && (
        <div className="dropdown of-menu" id={panelId} role="group" aria-label={`Order flow for ${ws.symbol}`}>
          <div className="search-section of-section">Chart layers · {ws.symbol}</div>

          <Switch label="Depth heatmap" checked={s.heatmap} onChange={(v) => updateSettings({ heatmap: v })}>
            {s.heatmap ? <StatusLine status={heatmapStatus(heatmap)} onRetry={() => void heatmap?.reload()} /> : <span className="of-hint">Resting liquidity behind the candles</span>}
          </Switch>
          <label className={`of-slider${s.heatmap ? "" : " disabled"}`}>
            <span>Intensity</span>
            <input
              type="range"
              min={0.25}
              max={4}
              step={0.25}
              value={s.intensity}
              disabled={!s.heatmap}
              aria-valuetext={`${s.intensity}×`}
              onChange={(e) => updateSettings({ intensity: Number(e.target.value) })}
            />
            <span className="num">{s.intensity.toFixed(2)}×</span>
          </label>

          <div className="of-row of-row-stack">
            <div className="of-row-text">
              <span className="of-row-label" id={`${panelId}-fp`}>
                Footprint
              </span>
              {s.footprint !== "off" ? (
                <StatusLine status={footprintStatus(trades)} onRetry={() => void trades?.reload()} />
              ) : (
                <span className="of-hint">Bid × ask volume per price, POC and imbalances</span>
              )}
            </div>
            <div className="seg" role="group" aria-labelledby={`${panelId}-fp`}>
              {FOOTPRINT_MODES.map((m) => (
                <button key={m.value} type="button" className={s.footprint === m.value ? "on" : ""} aria-pressed={s.footprint === m.value} title={m.hint} onClick={() => updateSettings({ footprint: m.value })}>
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <Switch label="CVD pane" checked={s.cvd} onChange={(v) => updateSettings({ cvd: v })}>
            <span className="of-hint">Cumulative taker buy − sell volume</span>
          </Switch>

          <Switch label="Large trades" checked={s.bubbles} onChange={(v) => updateSettings({ bubbles: v })}>
            {s.bubbles ? (
              <StatusLine status={footprintStatus(trades)} onRetry={() => void trades?.reload()} />
            ) : (
              <span className="of-hint">Bubbles sized by notional (top 0.5% of trades)</span>
            )}
          </Switch>

          <button
            type="button"
            className="menu-row of-dom-link"
            onClick={() => {
              ws.openSidebarTab(DOM_TAB_ID);
              close();
            }}
          >
            <Icon name="book" />
            Open DOM ladder
          </button>
        </div>
      )}
    </div>
  );
}
