"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { ScreenerIcon } from "./icons";
import {
  FIELD_GROUPS,
  fieldLabel,
  isRangeOp,
  newId,
  NUMERIC_FIELDS,
  NUMERIC_OPS,
  OP_LABEL,
  OP_TITLE,
  TREND_FIELDS,
  TRENDS,
  withOp,
  type Condition,
  type NumericField,
  type TrendField,
} from "./screens";
import styles from "./screener.module.css";

const isTrendField = (f: string): f is TrendField => f in TREND_FIELDS;

/** Id of a condition's field picker, so a chip above the table can jump to its editor. */
export const conditionEditorId = (id: string) => `screener-cond-${id}`;

/** Moves focus to a condition's editor in the side column (from its chip). */
export function focusCondition(id: string) {
  const el = document.getElementById(conditionEditorId(id));
  if (!el) return;
  el.scrollIntoView({ block: "nearest" });
  el.focus();
}

function withField(c: Condition, field: string): Condition {
  if (isTrendField(field)) return { id: c.id, field, op: "is", value: c.op === "is" ? c.value : "up" };
  if (c.op === "is") return { id: c.id, field: field as NumericField, op: ">=", value: 0 };
  return { ...c, field: field as NumericField };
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
  const add = () => {
    const id = newId();
    onChange([...conditions, { id, field: "changePct", op: ">=", value: 0 }]);
    requestAnimationFrame(() => focusCondition(id));
  };

  return (
    <div className={styles.builder}>
      {conditions.length === 0 && <p className={styles.hint}>No conditions: every pair is listed.</p>}
      <ul className={styles.condList} aria-label="Conditions">
        {conditions.map((c, i) => {
          const name = fieldLabel(c.field);
          return (
            <li key={c.id} className={styles.cond}>
              <select
                id={conditionEditorId(c.id)}
                className={`input ${styles.condField}`}
                aria-label={`Condition ${i + 1} field`}
                value={c.field}
                onChange={(e) => set(c.id, withField(c, e.target.value))}
              >
                {FIELD_GROUPS.map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.fields.map((f) => (
                      <option key={f} value={f}>
                        {fieldLabel(f)}
                      </option>
                    ))}
                  </optgroup>
                ))}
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
                    {NUMERIC_OPS.map((op) => (
                      <button key={op} className={c.op === op ? "on" : ""} aria-pressed={c.op === op} onClick={() => set(c.id, withOp(c, op))} title={OP_TITLE[op]}>
                        {OP_LABEL[op]}
                      </button>
                    ))}
                  </div>
                  <span className={styles.condValues}>
                    <ValueInput
                      value={c.value}
                      step={NUMERIC_FIELDS[c.field].step}
                      label={isRangeOp(c.op) ? `${name} from` : `${name} value`}
                      onChange={(value) => set(c.id, { ...c, value })}
                    />
                    {"value2" in c && (
                      <>
                        <span className={styles.condUnit} aria-hidden>
                          and
                        </span>
                        <ValueInput value={c.value2} step={NUMERIC_FIELDS[c.field].step} label={`${name} to`} onChange={(value2) => set(c.id, { ...c, value2 })} />
                      </>
                    )}
                    <span className={styles.condUnit}>{NUMERIC_FIELDS[c.field].unit ?? ""}</span>
                  </span>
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
