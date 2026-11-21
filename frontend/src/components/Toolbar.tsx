"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CHART_TYPES,
  LAYOUTS,
  TIMEFRAMES,
  type ChartType,
  type IndicatorKey,
  type IndicatorSettings,
  type Interval,
  type Layout,
  type ScaleMode,
} from "@/lib/types";
import SymbolSearch from "./SymbolSearch";

interface Props {
  symbol: string;
  interval: Interval;
  indicators: IndicatorSettings;
  chartType: ChartType;
  scale: ScaleMode;
  watchlist: string[];
  layout: Layout;
  onSymbol: (s: string) => void;
  onInterval: (i: Interval) => void;
  onIndicators: (s: IndicatorSettings) => void;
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

const LABELS: Record<IndicatorKey, string> = {
  sma: "SMA",
  ema: "EMA",
  bb: "BB",
  vwap: "VWAP",
  rsi: "RSI",
  stochRsi: "Stoch RSI",
  macd: "MACD",
  atr: "ATR",
};

export default function Toolbar(p: Props) {
  return (
    <div className="toolbar">
      <SymbolSearch symbol={p.symbol} watchlist={p.watchlist} onSelect={p.onSymbol} onToggleWatch={p.onToggleWatch} />
      <div className="divider" />
      <IntervalPicker value={p.interval} onChange={p.onInterval} />
      <div className="divider" />
      <ChartTypeMenu value={p.chartType} onChange={p.onChartType} />
      <div className="scale-modes" role="group" aria-label="Price scale">
        <button
          className={`tf ${p.scale === "percent" ? "active" : ""}`}
          title="Percent scale: % change from the first visible bar"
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
      <IndicatorMenu value={p.indicators} onChange={p.onIndicators} />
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

function IntervalPicker({ value, onChange }: { value: Interval; onChange: (i: Interval) => void }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  return (
    <div className="timeframes" ref={ref}>
      {TIMEFRAMES.filter((tf) => tf.favorite || tf.value === value).map((tf) => (
        <button key={tf.value} className={`tf ${value === tf.value ? "active" : ""}`} onClick={() => onChange(tf.value)}>
          {tf.label}
        </button>
      ))}
      <button
        className={`tf caret ${open ? "active" : ""}`}
        title="More timeframes"
        aria-label="More timeframes"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Caret />
      </button>
      {open && (
        <div className="dropdown tf-dropdown" role="menu">
          {GROUPS.map((g) => (
            <div key={g} className="tf-group">
              <div className="ind-group">{g}</div>
              <div className="tf-grid">
                {TIMEFRAMES.filter((tf) => tf.group === g).map((tf) => (
                  <button
                    key={tf.value}
                    role="menuitemradio"
                    aria-checked={tf.value === value}
                    className={`tf ${tf.value === value ? "active" : ""}`}
                    onClick={() => {
                      onChange(tf.value);
                      setOpen(false);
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
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  const label = CHART_TYPES.find((c) => c.value === value)?.label ?? "Candles";
  return (
    <div className="chart-type-menu" ref={ref}>
      <button
        className={`tf icon ${open ? "active" : ""}`}
        title={`Chart type: ${label}`}
        aria-label={`Chart type: ${label}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <ChartTypeIcon type={value} />
      </button>
      {open && (
        <div className="dropdown type-dropdown" role="menu">
          {CHART_TYPES.map((c) => (
            <button
              key={c.value}
              role="menuitemradio"
              aria-checked={c.value === value}
              className={`menu-row ${c.value === value ? "active" : ""}`}
              onClick={() => {
                onChange(c.value);
                setOpen(false);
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

function IndicatorMenu({ value, onChange }: { value: IndicatorSettings; onChange: (s: IndicatorSettings) => void }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);

  const set = <K extends IndicatorKey>(key: K, patch: Partial<IndicatorSettings[K]>) =>
    onChange({ ...value, [key]: { ...value[key], ...patch } });

  const num = (v: string, min = 1, max = 500) => Math.max(min, Math.min(max, Math.round(Number(v) || min)));
  const dec = (v: string, min = 0.1, max = 10) => Math.max(min, Math.min(max, Math.round((Number(v) || min) * 10) / 10));

  const enabled = (Object.keys(LABELS) as IndicatorKey[]).filter((k) => value[k].enabled);

  return (
    <div className="indicator-menu" ref={ref}>
      <button className={`tf ${open ? "active" : ""}`} onClick={() => setOpen((o) => !o)}>
        <span className="fx">ƒx</span> Indicators
      </button>
      <div className="chips">
        {enabled.map((k) => (
          <button key={k} className="chip" onClick={() => set(k, { enabled: false })} title="Remove">
            {LABELS[k]} ×
          </button>
        ))}
      </div>
      {open && (
        <div className="dropdown indicator-dropdown">
          <div className="ind-group">On the price chart</div>
          <Row label="SMA" checked={value.sma.enabled} onCheck={(c) => set("sma", { enabled: c })}>
            <NumInput label="Period" value={value.sma.period} onChange={(v) => set("sma", { period: num(v) })} />
          </Row>
          <Row label="EMA" checked={value.ema.enabled} onCheck={(c) => set("ema", { enabled: c })}>
            <NumInput label="Period" value={value.ema.period} onChange={(v) => set("ema", { period: num(v) })} />
          </Row>
          <Row label="Bollinger" checked={value.bb.enabled} onCheck={(c) => set("bb", { enabled: c })}>
            <NumInput label="Period" value={value.bb.period} onChange={(v) => set("bb", { period: num(v, 2) })} />
            <NumInput label="Mult" step={0.1} value={value.bb.mult} onChange={(v) => set("bb", { mult: dec(v) })} />
          </Row>
          <Row label="VWAP" checked={value.vwap.enabled} onCheck={(c) => set("vwap", { enabled: c })}>
            <span className="ind-note">resets daily (UTC)</span>
          </Row>
          <div className="ind-group">In their own panel</div>
          <Row label="RSI" checked={value.rsi.enabled} onCheck={(c) => set("rsi", { enabled: c })}>
            <NumInput label="Period" value={value.rsi.period} onChange={(v) => set("rsi", { period: num(v, 2) })} />
          </Row>
          <Row label="Stoch RSI" checked={value.stochRsi.enabled} onCheck={(c) => set("stochRsi", { enabled: c })}>
            <NumInput label="RSI" value={value.stochRsi.rsiPeriod} onChange={(v) => set("stochRsi", { rsiPeriod: num(v, 2) })} />
            <NumInput label="Stoch" value={value.stochRsi.stochPeriod} onChange={(v) => set("stochRsi", { stochPeriod: num(v, 2) })} />
            <NumInput label="K" value={value.stochRsi.k} onChange={(v) => set("stochRsi", { k: num(v) })} />
            <NumInput label="D" value={value.stochRsi.d} onChange={(v) => set("stochRsi", { d: num(v) })} />
          </Row>
          <Row label="MACD" checked={value.macd.enabled} onCheck={(c) => set("macd", { enabled: c })}>
            <NumInput label="Fast" value={value.macd.fast} onChange={(v) => set("macd", { fast: num(v) })} />
            <NumInput label="Slow" value={value.macd.slow} onChange={(v) => set("macd", { slow: num(v) })} />
            <NumInput label="Sig" value={value.macd.signal} onChange={(v) => set("macd", { signal: num(v) })} />
          </Row>
          <Row label="ATR" checked={value.atr.enabled} onCheck={(c) => set("atr", { enabled: c })}>
            <NumInput label="Period" value={value.atr.period} onChange={(v) => set("atr", { period: num(v) })} />
          </Row>
        </div>
      )}
    </div>
  );
}

function Row({
  label,
  checked,
  onCheck,
  children,
}: {
  label: string;
  checked: boolean;
  onCheck: (c: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="ind-row">
      <label className="ind-toggle">
        <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} />
        <span>{label}</span>
      </label>
      <div className="ind-params">{children}</div>
    </div>
  );
}

function NumInput({
  label,
  value,
  step,
  onChange,
}: {
  label: string;
  value: number;
  step?: number;
  onChange: (v: string) => void;
}) {
  return (
    <label className="num">
      <span>{label}</span>
      <input type="number" value={value} step={step} onChange={(e) => onChange(e.target.value)} />
    </label>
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
