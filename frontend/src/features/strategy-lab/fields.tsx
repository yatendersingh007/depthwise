"use client";

import { useEffect, useState, type ReactNode } from "react";

/** Number input that only reports values inside [min, max] and tolerates half-typed text. */
export function NumInput({
  value,
  min,
  max,
  step = 1,
  label,
  className = "input lab-num",
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Accessible name when there is no visible label. */
  label?: string;
  className?: string;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      type="number"
      inputMode="decimal"
      className={className}
      aria-label={label}
      value={text}
      min={min}
      max={max}
      step={step}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isFinite(n) && n >= min && n <= max) onChange(step >= 1 ? Math.round(n) : n);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

/** Labelled row: `.field` layout with a number input. */
export function NumField({ label, suffix, ...rest }: { label: string; suffix?: string } & Omit<Parameters<typeof NumInput>[0], "label" | "className">) {
  return (
    <label className="field">
      <span>
        {label}
        {suffix && <em> {suffix}</em>}
      </span>
      <NumInput {...rest} className="" />
    </label>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: ReactNode;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Pill segmented control (`.seg`) with pressed state. */
export function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className={o.value === value ? "on" : ""} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Uppercase section label with optional trailing content. */
export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="lab-section" aria-label={title}>
      <header className="lab-section-head">
        <h3>{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

/** Progress bar for loading / running tasks. */
export function ProgressBar({ done, total, label }: { done: number; total: number; label: string }) {
  const pct = total > 0 ? Math.min(100, (done / total) * 100) : 0;
  return (
    <div className="tester-progress lab-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total || undefined} aria-valuenow={total ? done : undefined}>
      <div className={`bar ${total ? "" : "lab-indeterminate"}`} style={{ width: total ? `${pct}%` : "40%" }} />
      <span>
        {label}…{total > 0 && ` ${done.toLocaleString()} / ${total.toLocaleString()}`}
      </span>
    </div>
  );
}
