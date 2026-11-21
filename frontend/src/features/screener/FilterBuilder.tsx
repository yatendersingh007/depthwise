"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { ScreenerIcon } from "./icons";
import { newId, NUMERIC_FIELDS, TREND_FIELDS, TRENDS, type Condition, type NumericField, type TrendField } from "./screens";
import styles from "./screener.module.css";

const isTrendField = (f: string): f is TrendField => f in TREND_FIELDS;

function withField(c: Condition, field: string): Condition {
  if (isTrendField(field)) return { id: c.id, field, op: "is", value: c.op === "is" ? c.value : "up" };
  return { id: c.id, field: field as NumericField, op: c.op === "is" ? ">=" : c.op, value: c.op === "is" ? 0 : c.value };
}

/** Number input that lets the text be mid-edit ("-", "0.") without losing the last valid value. */
function ValueInput({ value, step, label, onChange }: { value: number; step: number; label: string; onChange(v: number): void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((t) => (Number(t) === value ? t : String(value)));
  }, [value]);
  return (
    <input
      className={`input num ${styles.condValue}`}
      type="number"
      inputMode="decimal"
      step={step}
      value={text}
      aria-label={label}
      onChange={(e) => {
        setText(e.target.value);
        const n = e.target.valueAsNumber;
        if (Number.isFinite(n)) onChange(n);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

export function FilterBuilder({ conditions, onChange }: { conditions: readonly Condition[]; onChange(next: Condition[]): void }) {
  const set = (id: string, next: Condition) => onChange(conditions.map((c) => (c.id === id ? next : c)));
  const remove = (id: string) => onChange(conditions.filter((c) => c.id !== id));
  const add = () => onChange([...conditions, { id: newId(), field: "changePct", op: ">=", value: 0 }]);

  return (
    <div className={styles.builder}>
      {conditions.length === 0 && <p className={styles.hint}>No conditions: every pair is listed.</p>}
      <ul className={styles.condList} aria-label="Conditions">
        {conditions.map((c, i) => {
          const name = isTrendField(c.field) ? TREND_FIELDS[c.field] : NUMERIC_FIELDS[c.field].label;
          return (
            <li key={c.id} className={styles.cond}>
              <select
                className={`input ${styles.condField}`}
                aria-label={`Condition ${i + 1} field`}
                value={c.field}
                onChange={(e) => set(c.id, withField(c, e.target.value))}
              >
                <optgroup label="Metrics">
                  {(Object.keys(NUMERIC_FIELDS) as NumericField[]).map((f) => (
                    <option key={f} value={f}>
                      {NUMERIC_FIELDS[f].label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Trend">
                  {(Object.keys(TREND_FIELDS) as TrendField[]).map((f) => (
                    <option key={f} value={f}>
                      {TREND_FIELDS[f]}
                    </option>
                  ))}
                </optgroup>
              </select>
              {c.op === "is" ? (
                <select
                  className={`input ${styles.condTrend}`}
                  aria-label={`${name} is`}
                  value={c.value}
                  onChange={(e) => set(c.id, { ...c, value: e.target.value as (typeof TRENDS)[number] })}
                >
                  {TRENDS.map((t) => (
                    <option key={t} value={t}>
                      is {t}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <div className={`seg ${styles.condOp}`} role="group" aria-label={`${name} comparison`}>
                    {([">=", "<="] as const).map((op) => (
                      <button key={op} className={c.op === op ? "on" : ""} aria-pressed={c.op === op} onClick={() => set(c.id, { ...c, op })} title={op === ">=" ? "At least" : "At most"}>
                        {op === ">=" ? "≥" : "≤"}
                      </button>
                    ))}
                  </div>
                  <ValueInput value={c.value} step={NUMERIC_FIELDS[c.field].step} label={`${name} value`} onChange={(value) => set(c.id, { ...c, value })} />
                  <span className={styles.condUnit}>{NUMERIC_FIELDS[c.field].unit ?? ""}</span>
                </>
              )}
              <button className="icon-btn ghost small" onClick={() => remove(c.id)} aria-label={`Remove condition ${i + 1} (${name})`} title="Remove">
                <Icon name="close" size={14} />
              </button>
            </li>
          );
        })}
      </ul>
      <button className={`btn small ${styles.addBtn}`} onClick={add}>
        <ScreenerIcon name="plus" size={14} /> Add condition
      </button>
    </div>
  );
}
