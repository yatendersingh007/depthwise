"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { defaultCondition, KIND_LABEL, LEVEL_OP_LABEL } from "./describe";
import { AlertIcon } from "./icons";
import type { Condition, ConditionKind, CrossOp, LevelOp } from "./types";
import s from "./alerts.module.css";

/** A number input that lets the user type freely ("0.", "") and reports only valid numbers. */
function NumField({
  label,
  value,
  onChange,
  min,
  max,
  step = "any",
  integer = false,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  step?: string;
  integer?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((t) => (Number(t) === value ? t : String(value)));
  }, [value]);
  const n = Number(text);
  const invalid = text.trim() === "" || !Number.isFinite(n) || (integer && !Number.isInteger(n)) || (min != null && n < min) || (max != null && n > max);
  return (
    <span className={s.stack}>
      <label className={s.label} htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="input num"
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={text}
        aria-invalid={invalid}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value.trim() !== "" && Number.isFinite(v)) onChange(v);
        }}
      />
    </span>
  );
}

function Pick<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Record<T, string>; onChange: (v: T) => void }) {
  const id = useId();
  return (
    <span className={s.stack}>
      <label className={s.label} htmlFor={id}>
        {label}
      </label>
      <select id={id} className={`input ${s.select}`} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {(Object.keys(options) as T[]).map((k) => (
          <option key={k} value={k}>
            {options[k]}
          </option>
        ))}
      </select>
    </span>
  );
}

const CROSS_LABEL: Record<CrossOp, string> = { crosses_above: "crosses above", crosses_below: "crosses below" };

/** Problems the server would reject, shown inline before saving. */
export function conditionProblem(c: Condition): string | null {
  const bad = (n: number) => !Number.isFinite(n);
  switch (c.kind) {
    case "price":
      return bad(c.value) || c.value <= 0 ? "Price level must be above 0" : null;
    case "change":
      return bad(c.pct) || c.pct < 0.01 ? "Move must be at least 0.01%" : !Number.isInteger(c.bars) || c.bars < 1 || c.bars > 500 ? "Bars must be 1 to 500" : null;
    case "rsi":
      return bad(c.value) || c.value < 0 || c.value > 100 ? "RSI level must be 0 to 100" : !Number.isInteger(c.period) || c.period < 1 ? "RSI period must be a whole number" : null;
    case "ma_cross":
    case "macd_cross":
      return !Number.isInteger(c.fast) || !Number.isInteger(c.slow) || c.fast < 1 ? "Periods must be whole numbers" : c.fast >= c.slow ? "Fast period must be shorter than slow" : null;
    case "bb_touch":
      return !Number.isInteger(c.period) || c.period < 1 ? "Period must be a whole number" : bad(c.mult) || c.mult < 0.1 ? "Width must be at least 0.1" : null;
  }
}

export function ConditionRow({
  index,
  condition: c,
  price,
  onChange,
  onRemove,
}: {
  index: number;
  condition: Condition;
  price: number | null;
  onChange: (c: Condition) => void;
  onRemove?: () => void;
}) {
  const kindId = useId();
  const problem = conditionProblem(c);
  let fields: ReactNode;
  switch (c.kind) {
    case "price":
      fields = (
        <>
          <Pick<LevelOp> label="When price" value={c.op} options={LEVEL_OP_LABEL} onChange={(op) => onChange({ ...c, op })} />
          <NumField label="Level" value={c.value} min={0} onChange={(value) => onChange({ ...c, value })} />
        </>
      );
      break;
    case "change":
      fields = (
        <>
          <Pick label="Direction" value={c.direction} options={{ either: "Up or down", up: "Up", down: "Down" }} onChange={(direction) => onChange({ ...c, direction })} />
          <NumField label="At least %" value={c.pct} min={0.01} onChange={(pct) => onChange({ ...c, pct })} />
          <NumField label="Within bars" value={c.bars} min={1} max={500} step="1" integer onChange={(bars) => onChange({ ...c, bars })} />
        </>
      );
      break;
    case "rsi":
      fields = (
        <>
          <NumField label="Period" value={c.period} min={1} max={200} step="1" integer onChange={(period) => onChange({ ...c, period })} />
          <Pick<LevelOp> label="When RSI" value={c.op} options={LEVEL_OP_LABEL} onChange={(op) => onChange({ ...c, op })} />
          <NumField label="Level" value={c.value} min={0} max={100} onChange={(value) => onChange({ ...c, value })} />
        </>
      );
      break;
    case "ma_cross":
      fields = (
        <>
          <Pick label="Average" value={c.ma} options={{ ema: "EMA", sma: "SMA" }} onChange={(ma) => onChange({ ...c, ma })} />
          <NumField label="Fast" value={c.fast} min={1} max={400} step="1" integer onChange={(fast) => onChange({ ...c, fast })} />
          <Pick<CrossOp> label="Fast" value={c.op} options={CROSS_LABEL} onChange={(op) => onChange({ ...c, op })} />
          <NumField label="Slow" value={c.slow} min={2} max={400} step="1" integer onChange={(slow) => onChange({ ...c, slow })} />
        </>
      );
      break;
    case "macd_cross":
      fields = (
        <>
          <NumField label="Fast" value={c.fast} min={1} max={200} step="1" integer onChange={(fast) => onChange({ ...c, fast })} />
          <NumField label="Slow" value={c.slow} min={2} max={300} step="1" integer onChange={(slow) => onChange({ ...c, slow })} />
          <NumField label="Signal" value={c.signal} min={1} max={100} step="1" integer onChange={(signal) => onChange({ ...c, signal })} />
          <Pick<CrossOp> label="MACD line" value={c.op} options={CROSS_LABEL} onChange={(op) => onChange({ ...c, op })} />
        </>
      );
      break;
    case "bb_touch":
      fields = (
        <>
          <NumField label="Period" value={c.period} min={1} max={200} step="1" integer onChange={(period) => onChange({ ...c, period })} />
          <NumField label="Width (σ)" value={c.mult} min={0.1} max={10} onChange={(mult) => onChange({ ...c, mult })} />
          <Pick label="Band" value={c.band} options={{ either: "Either", upper: "Upper", lower: "Lower" }} onChange={(band) => onChange({ ...c, band })} />
        </>
      );
      break;
  }

  return (
    <div className={`${s.card} ${s.cond}`} role="group" aria-label={`Condition ${index + 1}`}>
      <div className={s.condHead}>
        <label className="sr-only" htmlFor={kindId}>
          Condition type
        </label>
        <select
          id={kindId}
          className={`input ${s.select}`}
          value={c.kind}
          onChange={(e) => onChange(defaultCondition(e.target.value as ConditionKind, price))}
        >
          {(Object.keys(KIND_LABEL) as ConditionKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
        {onRemove && (
          <button type="button" className="icon-btn small ghost" onClick={onRemove} aria-label={`Remove condition ${index + 1}`} title="Remove condition">
            <AlertIcon name="trash" />
          </button>
        )}
      </div>
      <div className={s.condFields}>{fields}</div>
      {problem && (
        <p className={s.fieldError} role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
