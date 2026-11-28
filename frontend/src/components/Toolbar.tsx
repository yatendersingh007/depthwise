"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { focusMenuItem, menuKeys } from "@/lib/a11y";
import {
  CHART_TYPES,
  LAYOUTS,
  TIMEFRAMES,
  type ChartType,
  type Interval,
  type Layout,
  type ScaleMode,
} from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { exchangeLabel, parseSymbol, supportsInterval } from "@/lib/markets";
import { useVenues } from "@/lib/useVenues";
import { resolveKeymap } from "@/features/drawings/shortcuts";
import { useDrawings } from "@/features/drawings/store";
import { shortcutLabel } from "@/features/drawings/tools";
import { Icon } from "./shell/Icon";
import SymbolSearch from "./SymbolSearch";

interface Props {
  symbol: string;
  interval: Interval;
  chartType: ChartType;
  scale: ScaleMode;
  watchlist: string[];
  layout: Layout;
  onSymbol: (s: string) => void;
  onInterval: (i: Interval) => void;
  onChartType: (t: ChartType) => void;
  onScale: (s: ScaleMode) => void;
  onToggleWatch: (s: string) => void;
  onLayout: (l: Layout) => void;
}

/** Closes a popup on a press outside the returned ref's element, or on Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

/** A trigger + role="menu" popup: focuses the checked item on open and returns focus to the trigger on close. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) focusMenuItem(menuRef.current);
  }, [open]);
  const closeAndRefocus = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const trigger = { ref: triggerRef, "aria-haspopup": "menu" as const, "aria-expanded": open, onClick: () => setOpen((o) => !o) };
  const menu = {
    ref: menuRef,
    role: "menu",
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeAndRefocus();
      } else menuKeys(e);
    },
  };
  // Tabbing out of the trigger + menu closes it; outside presses are handled by useDismiss.
  const onBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
  };
  return { open, ref, onBlur, trigger, menu, closeAndRefocus };
}

export default function Toolbar(p: Props) {
  return (
    <div className="toolbar">
      <SymbolSearch symbol={p.symbol} watchlist={p.watchlist} onSelect={p.onSymbol} onToggleWatch={p.onToggleWatch} />
      <div className="divider" />
      <IntervalPicker symbol={p.symbol} value={p.interval} onChange={p.onInterval} />
      <div className="divider" />
      <ChartTypeMenu value={p.chartType} onChange={p.onChartType} />
      <div className="scale-modes" role="group" aria-label="Price scale">
        <button
          className={`tf ${p.scale === "percent" ? "active" : ""}`}
          title="Percent scale: % change from the first visible bar"
          aria-label="Percent scale"
          aria-pressed={p.scale === "percent"}
          onClick={() => p.onScale(p.scale === "percent" ? "normal" : "percent")}
        >
          %
        </button>
        <button
          className={`tf ${p.scale === "log" ? "active" : ""}`}
          title="Logarithmic scale"
          aria-pressed={p.scale === "log"}
          onClick={() => p.onScale(p.scale === "log" ? "normal" : "log")}
        >
          log
        </button>
      </div>
      <div className="divider" />
      <IndicatorButton />
      <div className="divider" />
      <div className="layouts" role="group" aria-label="Chart layout">
        {LAYOUTS.filter((l) => l.quick || l.value === p.layout).map((l) => (
          <button
            key={l.value}
            className={`tf icon ${p.layout === l.value ? "active" : ""}`}
            title={l.label}
            aria-label={l.label}
            aria-pressed={p.layout === l.value}
            onClick={() => p.onLayout(l.value)}
          >
            <LayoutIcon layout={l.value} />
          </button>
        ))}
      </div>
    </div>
  );
}

const GROUPS = ["Minutes", "Hours", "Days"] as const;

/** Why a timeframe button is disabled: the chart's venue has no bars at that interval (e.g. Dhan has no 6H). */
const unservedTitle = (symbol: string) => `${exchangeLabel(parseSymbol(symbol).exchange)} has no bars at this timeframe`;

function IntervalPicker({ symbol, value, onChange }: { symbol: string; value: Interval; onChange: (i: Interval) => void }) {
  const { open, ref, onBlur, trigger, menu, closeAndRefocus } = useMenu();
  // Re-render when the server's venue list (with each venue's intervals) arrives.
  useVenues();
  const served = (i: Interval) => supportsInterval(symbol, i);
  return (
    <div className="timeframes" ref={ref} onBlur={onBlur} role="group" aria-label="Timeframe">
      {TIMEFRAMES.filter((tf) => tf.favorite || tf.value === value).map((tf) => (
        <button
          key={tf.value}
          className={`tf ${value === tf.value ? "active" : ""}`}
          aria-pressed={value === tf.value}
          disabled={!served(tf.value)}
          title={served(tf.value) ? undefined : unservedTitle(symbol)}
          onClick={() => onChange(tf.value)}
        >
          {tf.label}
        </button>
      ))}
      <button className={`tf caret ${open ? "active" : ""}`} title="More timeframes" aria-label="More timeframes" {...trigger}>
        <Caret />
      </button>
      {open && (
        <div className="dropdown tf-dropdown" aria-label="Timeframes" {...menu}>
          {GROUPS.map((g) => (
            <div key={g} className="tf-group">
              <div className="ind-group">{g}</div>
              <div className="tf-grid">
                {TIMEFRAMES.filter((tf) => tf.group === g).map((tf) => (
                  <button
                    key={tf.value}
                    role="menuitemradio"
                    aria-checked={tf.value === value}
                    tabIndex={-1}
                    className={`tf ${tf.value === value ? "active" : ""}`}
                    disabled={!served(tf.value)}
                    aria-disabled={!served(tf.value) || undefined}
                    title={served(tf.value) ? undefined : unservedTitle(symbol)}
                    onClick={() => {
                      onChange(tf.value);
                      closeAndRefocus();
                    }}
                  >
                    {tf.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ChartTypeMenu({ value, onChange }: { value: ChartType; onChange: (t: ChartType) => void }) {
  const { open, ref, onBlur, trigger, menu, closeAndRefocus } = useMenu();
  const label = CHART_TYPES.find((c) => c.value === value)?.label ?? "Candles";
  return (
    <div className="chart-type-menu" ref={ref} onBlur={onBlur}>
      <button
        className={`tf icon ${open ? "active" : ""}`}
        title={`Chart type: ${label}`}
        aria-label={`Chart type: ${label}`}
        {...trigger}
      >
        <ChartTypeIcon type={value} />
      </button>
      {open && (
        <div className="dropdown type-dropdown" aria-label="Chart type" {...menu}>
          {CHART_TYPES.map((c) => (
            <button
              key={c.value}
              role="menuitemradio"
              aria-checked={c.value === value}
              tabIndex={-1}
              className={`menu-row ${c.value === value ? "active" : ""}`}
              onClick={() => {
                onChange(c.value);
                closeAndRefocus();
              }}
            >
              <ChartTypeIcon type={c.value} />
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Caret() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M2 3.5 5 6.5 8 3.5" />
    </svg>
  );
}

const TYPE_ICONS: Record<ChartType, React.ReactNode> = {
  candles: (
    <>
      <path d="M6 3v3M6 13v4M14 6v2M14 15v3" />
      <rect x="4" y="6" width="4" height="7" rx="0.5" fill="currentColor" />
      <rect x="12" y="8" width="4" height="7" rx="0.5" />
    </>
  ),
  hollow: (
    <>
      <path d="M6 3v3M6 13v4M14 6v2M14 15v3" />
      <rect x="4" y="6" width="4" height="7" rx="0.5" />
      <rect x="12" y="8" width="4" height="7" rx="0.5" />
    </>
  ),
  bars: <path d="M6 3v14M4 6h2M6 13h2M14 5v13M12 8h2M14 15h2" />,
  line: <path d="M3 15l4-5 4 3 6-8" />,
  area: (
    <>
      <path d="M3 15l4-5 4 3 6-8v12H3z" fill="currentColor" fillOpacity="0.25" stroke="none" />
      <path d="M3 15l4-5 4 3 6-8" />
    </>
  ),
  heikin: (
    <>
      <path d="M6 2v3M6 12v5M14 5v3M14 14v4" />
      <rect x="4" y="5" width="4" height="7" rx="2" fill="currentColor" />
      <rect x="12" y="8" width="4" height="6" rx="2" />
    </>
  ),
};

function ChartTypeIcon({ type }: { type: ChartType }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {TYPE_ICONS[type]}
    </svg>
  );
}

/**
 * Opens the indicator picker (registered by src/features/indicators); also on the rebindable
 * "indicators" chart key (Shift+I by default). The count badge is the one place the accent
 * gradient appears in the indicator UI.
 */
function IndicatorButton() {
  const ws = useWorkspace();
  const { prefs } = useDrawings();
  const count = ws.indicators.length;
  const key = shortcutLabel(resolveKeymap(prefs.keymap).indicators);
  return (
    <div className="indicator-menu">
      <button className="tf" onClick={() => ws.openOverlay("indicators")} title={key ? `Indicators (${key})` : "Indicators"} aria-haspopup="dialog" aria-keyshortcuts={key || undefined}>
        <Icon name="indicator" size={15} /> Indicators
        {count > 0 && (
          <span className="count accent">
            {count}
            <span className="sr-only"> on this chart</span>
          </span>
        )}
      </button>
    </div>
  );
}

export function LayoutIcon({ layout }: { layout: Layout }) {
  const rects: [number, number, number, number][] = {
    "1": [[2, 2, 12, 12]],
    "2": [
      [2, 2, 5.5, 12],
      [8.5, 2, 5.5, 12],
    ],
    "2r": [
      [2, 2, 12, 5.5],
      [2, 8.5, 12, 5.5],
    ],
    "3": [
      [1.5, 2, 3.7, 12],
      [6.15, 2, 3.7, 12],
      [10.8, 2, 3.7, 12],
    ],
    "4": [
      [2, 2, 5.5, 5.5],
      [8.5, 2, 5.5, 5.5],
      [2, 8.5, 5.5, 5.5],
      [8.5, 8.5, 5.5, 5.5],
    ],
    "6": [
      [1.5, 2, 3.7, 5.5],
      [6.15, 2, 3.7, 5.5],
      [10.8, 2, 3.7, 5.5],
      [1.5, 8.5, 3.7, 5.5],
      [6.15, 8.5, 3.7, 5.5],
      [10.8, 8.5, 3.7, 5.5],
    ],
    "8": [
      [1, 2, 2.9, 5.5],
      [4.7, 2, 2.9, 5.5],
      [8.4, 2, 2.9, 5.5],
      [12.1, 2, 2.9, 5.5],
      [1, 8.5, 2.9, 5.5],
      [4.7, 8.5, 2.9, 5.5],
      [8.4, 8.5, 2.9, 5.5],
      [12.1, 8.5, 2.9, 5.5],
    ],
  }[layout] as [number, number, number, number][];
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
      {rects.map(([x, y, w, h], i) => (
        <rect key={i} x={x} y={y} width={w} height={h} rx="1" />
      ))}
    </svg>
  );
}
