"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { CROSS_OP_LABEL, defaultCondition, isRangeOp, KIND_LABEL, LEVEL_OP_LABEL, LEVEL_OR_RANGE_LABEL, withOp } from "./describe";
import { AlertIcon } from "./icons";
import type { Condition, ConditionKind, CrossOp, LevelOp, LevelOrRangeOp } from "./types";
import s from "./alerts.module.css";

/**
 * One rule as a sentence: "When [Price] [rises through] [72,000]", "When [RSI] [14] [enters the
 * range] [30] to [70]", "When the [EMA] [9] [rises through] the [EMA] [21]". Every control sits
 * inline with plain words around it and carries its own accessible name.
 */

/** A number input that lets the user type freely ("0.", "") and reports only valid numbers. */
function NumField({
  label,
  value,
  onChange,
  min,
  max,
  step = "any",
  integer = false,
  size = "md",
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  step?: string;
  integer?: boolean;
  size?: "sm" | "md";
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((t) => (Number(t) === value ? t : String(value)));
  }, [value]);
  const n = Number(text);
  const invalid = text.trim() === "" || !Number.isFinite(n) || (integer && !Number.isInteger(n)) || (min != null && n < min) || (max != null && n > max);
  return (
    <input
      className={`input num ${size === "sm" ? s.numSm : s.numMd}`}
      type="number"
      inputMode="decimal"
      aria-label={label}
      title={label}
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
  );
}

function Pick<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: Record<T, string>;
  onChange: (v: T) => void;
  disabled?: (v: T) => boolean;
}) {
  return (
    <select className={`input ${s.select} ${s.inlineSelect}`} aria-label={label} title={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {(Object.keys(options) as T[]).map((k) => (
        <option key={k} value={k} disabled={disabled?.(k)}>
          {options[k]}
        </option>
      ))}
    </select>
  );
}

const Word = ({ children }: { children: ReactNode }) => <span className={s.word}>{children}</span>;

const MA_LABEL = { ema: "EMA", sma: "SMA" } as const;
const DIRECTION_LABEL = { either: "up or down", up: "up", down: "down" } as const;
const BAND_LABEL = { either: "either", upper: "the upper", lower: "the lower" } as const;

/** Problems the server would reject, shown inline before saving. */
export function conditionProblem(c: Condition): string | null {
  const bad = (n: number) => !Number.isFinite(n);
  switch (c.kind) {
    case "price":
      if (bad(c.value) || c.value <= 0) return "Price level must be above 0";
      if (isRangeOp(c.op) && (c.high == null || bad(c.high) || c.high <= c.value)) return "The range's top must be above its bottom";
      return null;
    case "price_ma":
      return !Number.isInteger(c.period) || c.period < 1 || c.period > 400 ? "Average length must be a whole number, 1 to 400" : null;
    case "change":
      return bad(c.pct) || c.pct < 0.01 ? "Move must be at least 0.01%" : !Number.isInteger(c.bars) || c.bars < 1 || c.bars > 500 ? "Candles back must be 1 to 500" : null;
    case "rsi":
      if (bad(c.value) || c.value < 0 || c.value > 100) return "RSI level must be 0 to 100";
      if (!Number.isInteger(c.period) || c.period < 1) return "RSI length must be a whole number";
      if (isRangeOp(c.op) && (c.high == null || bad(c.high) || c.high > 100 || c.high <= c.value)) return "The range's top must be above its bottom (at most 100)";
      return null;
    case "ma_cross":
    case "macd_cross":
      return !Number.isInteger(c.fast) || !Number.isInteger(c.slow) || c.fast < 1 ? "Lengths must be whole numbers" : c.fast >= c.slow ? "The fast length must be shorter than the slow one" : null;
    case "bb_touch":
      return !Number.isInteger(c.period) || c.period < 1 ? "Length must be a whole number" : bad(c.mult) || c.mult < 0.1 ? "Width must be at least 0.1" : null;
  }
}

export function ConditionRow({
  index,
  condition: c,
  price,
  onChange,
  onRemove,
  priceOnly = false,
}: {
  index: number;
  condition: Condition;
  price: number | null;
  onChange: (c: Condition) => void;
  onRemove?: () => void;
  /** Device alerts (signed out) watch the price only: other subjects are listed but disabled. */
  priceOnly?: boolean;
}) {
  const kindId = useId();
  const problem = conditionProblem(c);
  const subjects = Object.fromEntries(
    (Object.keys(KIND_LABEL) as ConditionKind[]).map((k) => [k, priceOnly && k !== "price" ? `${KIND_LABEL[k]} (sign in)` : KIND_LABEL[k]]),
  ) as Record<ConditionKind, string>;

  let rest: ReactNode;
  switch (c.kind) {
    case "price":
      rest = (
        <>
          <Pick<LevelOrRangeOp> label="What the price does" value={c.op} options={LEVEL_OR_RANGE_LABEL} onChange={(op) => onChange(withOp(c, op))} />
          <NumField label={isRangeOp(c.op) ? "Range bottom" : "Price level"} value={c.value} min={0} onChange={(value) => onChange({ ...c, value })} />
          {isRangeOp(c.op) && (
            <>
              <Word>to</Word>
              <NumField label="Range top" value={c.high ?? c.value} min={0} onChange={(high) => onChange({ ...c, high })} />
            </>
          )}
        </>
      );
      break;
    case "price_ma":
      rest = (
        <>
          <Pick<LevelOp> label="What the price does" value={c.op} options={LEVEL_OP_LABEL} onChange={(op) => onChange({ ...c, op })} />
          <Word>the</Word>
          <Pick label="Average type" value={c.ma} options={MA_LABEL} onChange={(ma) => onChange({ ...c, ma })} />
          <NumField label="Average length" size="sm" value={c.period} min={1} max={400} step="1" integer onChange={(period) => onChange({ ...c, period })} />
        </>
      );
      break;
    case "change":
      rest = (
        <>
          <Word>is</Word>
          <Pick label="Direction" value={c.direction} options={DIRECTION_LABEL} onChange={(direction) => onChange({ ...c, direction })} />
          <Word>at least</Word>
          <NumField label="Move, percent" size="sm" value={c.pct} min={0.01} onChange={(pct) => onChange({ ...c, pct })} />
          <Word>% vs the close</Word>
          <NumField label="Candles back" size="sm" value={c.bars} min={1} max={500} step="1" integer onChange={(bars) => onChange({ ...c, bars })} />
          <Word>candle{c.bars === 1 ? "" : "s"} back</Word>
        </>
      );
      break;
    case "rsi":
      rest = (
        <>
          <NumField label="RSI length" size="sm" value={c.period} min={1} max={200} step="1" integer onChange={(period) => onChange({ ...c, period })} />
          <Pick<LevelOrRangeOp> label="What RSI does" value={c.op} options={LEVEL_OR_RANGE_LABEL} onChange={(op) => onChange(withOp(c, op))} />
          <NumField label={isRangeOp(c.op) ? "Range bottom" : "RSI level"} size="sm" value={c.value} min={0} max={100} onChange={(value) => onChange({ ...c, value })} />
          {isRangeOp(c.op) && (
            <>
              <Word>to</Word>
              <NumField label="Range top" size="sm" value={c.high ?? c.value} min={0} max={100} onChange={(high) => onChange({ ...c, high })} />
            </>
          )}
        </>
      );
      break;
    case "ma_cross":
      rest = (
        <>
          <Word>: the</Word>
          <Pick label="Average type" value={c.ma} options={MA_LABEL} onChange={(ma) => onChange({ ...c, ma })} />
          <NumField label="Fast length" size="sm" value={c.fast} min={1} max={400} step="1" integer onChange={(fast) => onChange({ ...c, fast })} />
          <Pick<CrossOp> label="What the fast average does" value={c.op} options={CROSS_OP_LABEL} onChange={(op) => onChange({ ...c, op })} />
          <Word>the {MA_LABEL[c.ma]}</Word>
          <NumField label="Slow length" size="sm" value={c.slow} min={2} max={400} step="1" integer onChange={(slow) => onChange({ ...c, slow })} />
        </>
      );
      break;
    case "macd_cross":
      rest = (
        <>
          <NumField label="MACD fast length" size="sm" value={c.fast} min={1} max={200} step="1" integer onChange={(fast) => onChange({ ...c, fast })} />
          <Word>/</Word>
          <NumField label="MACD slow length" size="sm" value={c.slow} min={2} max={300} step="1" integer onChange={(slow) => onChange({ ...c, slow })} />
          <Pick<CrossOp> label="What the MACD line does" value={c.op} options={CROSS_OP_LABEL} onChange={(op) => onChange({ ...c, op })} />
          <Word>its signal</Word>
          <NumField label="Signal length" size="sm" value={c.signal} min={1} max={100} step="1" integer onChange={(signal) => onChange({ ...c, signal })} />
        </>
      );
      break;
    case "bb_touch":
      rest = (
        <>
          <NumField label="Band length" size="sm" value={c.period} min={1} max={200} step="1" integer onChange={(period) => onChange({ ...c, period })} />
          <Word>×</Word>
          <NumField label="Band width, standard deviations" size="sm" value={c.mult} min={0.1} max={10} onChange={(mult) => onChange({ ...c, mult })} />
          <Word>: a candle reaches</Word>
          <Pick label="Which band" value={c.band} options={BAND_LABEL} onChange={(band) => onChange({ ...c, band })} />
          <Word>band</Word>
        </>
      );
      break;
  }

  return (
    <div className={`${s.card} ${s.cond}`} role="group" aria-label={`Rule ${index + 1}`}>
      <div className={s.sentence}>
        <Word>{index === 0 ? "When" : "and"}</Word>
        <label className="sr-only" htmlFor={kindId}>
          What rule {index + 1} watches
        </label>
        <select
          id={kindId}
          className={`input ${s.select} ${s.inlineSelect} ${s.subject}`}
          value={c.kind}
          onChange={(e) => onChange(defaultCondition(e.target.value as ConditionKind, price))}
        >
          {(Object.keys(subjects) as ConditionKind[]).map((k) => (
            <option key={k} value={k} disabled={priceOnly && k !== "price" && k !== c.kind}>
              {subjects[k]}
            </option>
          ))}
        </select>
        {rest}
        {onRemove && (
          <button type="button" className={`icon-btn small ghost ${s.removeRule}`} onClick={onRemove} aria-label={`Remove rule ${index + 1}`} title="Remove this rule">
            <AlertIcon name="trash" />
          </button>
        )}
      </div>
      {problem && (
        <p className={s.fieldError} role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
