"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { FieldPicker } from "./FieldPicker";
import {
  applyQuick,
  conditionLabel,
  familyOf,
  FAMILIES,
  isRangeOp,
  newId,
  NUMERIC_FIELDS,
  NUMERIC_OPS,
  OP_LABEL,
  OP_TITLE,
  quickLabel,
  quickMatches,
  TF_LABEL,
  TIMEFRAMES,
  TREND_FIELDS,
  TRENDS,
  withField,
  withOp,
  withTimeframe,
  type Condition,
} from "./screens";
import styles from "./screener.module.css";

/** Id of a condition's field picker, so a chip above the table can jump to its editor. */
export const conditionEditorId = (id: string) => `screener-cond-${id}`;

/** Moves focus to a condition's editor in the side column (from its chip). */
export function focusCondition(id: string) {
  const el = document.getElementById(conditionEditorId(id));
  if (!el) return;
  el.scrollIntoView({ block: "nearest" });
  el.focus();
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

/**
 * The inline condition editor: field (searchable picker) → timeframe (for RSI and EMA trend) →
 * comparison → value(s), with plain numeric quick picks underneath.
 */
function ConditionEditor({ c, index, onChange, onRemove }: { c: Condition; index: number; onChange(next: Condition): void; onRemove(): void }) {
  const fam = familyOf(c.field);
  const name = conditionLabel(c);
  const fieldName = fam ? FAMILIES[fam.family].label : c.op === "is" ? "" : NUMERIC_FIELDS[c.field].label;
  const meta = c.op === "is" ? null : NUMERIC_FIELDS[c.field];
  return (
    <li className={styles.cond} aria-label={`Condition ${index + 1}: ${name}`}>
      <div className={styles.condLine}>
        <FieldPicker id={conditionEditorId(c.id)} value={c.field} label={`Condition ${index + 1} field`} onPick={(f) => onChange(withField(c, f))} />
        <button className="icon-btn ghost small" onClick={onRemove} aria-label={`Remove condition ${index + 1} (${name})`} title="Remove">
          <Icon name="close" size={14} />
        </button>
      </div>
      {fam && (
        <div className={`seg ${styles.condTf}`} role="group" aria-label={`${FAMILIES[fam.family].label} timeframe`}>
          {TIMEFRAMES.map((tf) => (
            <button key={tf} className={fam.tf === tf ? "on" : ""} aria-pressed={fam.tf === tf} onClick={() => onChange(withTimeframe(c, tf))} title={`${FAMILIES[fam.family].label} on ${TF_LABEL[tf]} candles`}>
              {TF_LABEL[tf]}
            </button>
          ))}
        </div>
      )}
      {c.op === "is" ? (
        <select
          className={`input ${styles.condTrend}`}
          aria-label={`${TREND_FIELDS[c.field]} is`}
          value={c.value}
          onChange={(e) => onChange({ ...c, value: e.target.value as (typeof TRENDS)[number] })}
        >
          {TRENDS.map((t) => (
            <option key={t} value={t}>
              is {t}
            </option>
          ))}
        </select>
      ) : (
        <>
          <div className={styles.condLine}>
            <div className={`seg ${styles.condOp}`} role="group" aria-label={`${fieldName} comparison`}>
              {NUMERIC_OPS.map((op) => (
                <button key={op} className={c.op === op ? "on" : ""} aria-pressed={c.op === op} onClick={() => onChange(withOp(c, op))} title={OP_TITLE[op]}>
                  {OP_LABEL[op]}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.condValues}>
            <ValueInput
              value={c.value}
              step={meta!.step}
              label={isRangeOp(c.op) ? `${fieldName} from` : `${fieldName} value`}
              onChange={(value) => onChange({ ...c, value })}
            />
            {"value2" in c && (
              <>
                <span className={styles.condUnit} aria-hidden>
                  and
                </span>
                <ValueInput value={c.value2} step={meta!.step} label={`${fieldName} to`} onChange={(value2) => onChange({ ...c, value2 })} />
              </>
            )}
            <span className={styles.condUnit}>{meta!.unit ?? ""}</span>
          </div>
          {meta!.quick && (
            <div className={styles.quickRow} role="group" aria-label={`Quick values for ${fieldName}`}>
              {meta!.quick.map((q) => {
                const on = quickMatches(c, q);
                return (
                  <button key={quickLabel(c.field, q)} className={`${styles.quick} ${on ? styles.quickOn : ""}`} aria-pressed={on} onClick={() => onChange(applyQuick(c, q))}>
                    {quickLabel(c.field, q)}
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </li>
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
        {conditions.map((c, i) => (
          <ConditionEditor key={c.id} c={c} index={i} onChange={(next) => set(c.id, next)} onRemove={() => remove(c.id)} />
        ))}
      </ul>
      <div className={styles.builderActions}>
        <button className="btn small" onClick={add}>
          <Icon name="plus" size={14} /> Add condition
        </button>
        {conditions.length > 0 && (
          <button className="btn small" onClick={() => onChange([])} title="Remove every condition (Ctrl+Z brings them back)">
            Clear all
          </button>
        )}
      </div>
    </div>
  );
}
