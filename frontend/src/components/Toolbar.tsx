"use client";

import { useEffect, useRef, useState } from "react";
import { LAYOUTS, TIMEFRAMES, type IndicatorKey, type IndicatorSettings, type Interval, type Layout } from "@/lib/types";
import SymbolSearch from "./SymbolSearch";

interface Props {
  symbol: string;
  interval: Interval;
  indicators: IndicatorSettings;
  watchlist: string[];
  layout: Layout;
  onSymbol: (s: string) => void;
  onInterval: (i: Interval) => void;
  onIndicators: (s: IndicatorSettings) => void;
  onToggleWatch: (s: string) => void;
  onLayout: (l: Layout) => void;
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
      <div className="timeframes">
        {TIMEFRAMES.map((tf) => (
          <button
            key={tf.value}
            className={`tf ${p.interval === tf.value ? "active" : ""}`}
            onClick={() => p.onInterval(tf.value)}
          >
            {tf.label}
          </button>
        ))}
      </div>
      <div className="divider" />
      <IndicatorMenu value={p.indicators} onChange={p.onIndicators} />
      <div className="divider" />
      <div className="layouts" role="group" aria-label="Chart layout">
        {LAYOUTS.map((l) => (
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

function IndicatorMenu({ value, onChange }: { value: IndicatorSettings; onChange: (s: IndicatorSettings) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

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

function LayoutIcon({ layout }: { layout: Layout }) {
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
    "4": [
      [2, 2, 5.5, 5.5],
      [8.5, 2, 5.5, 5.5],
      [2, 8.5, 5.5, 5.5],
      [8.5, 8.5, 5.5, 5.5],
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
