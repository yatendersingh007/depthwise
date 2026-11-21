"use client";

import { useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { OP_LABELS } from "@/lib/strategy/describe";
import {
  COMPARE_OPS,
  INDICATORS,
  INDICATOR_IDS,
  MAX_GROUP_DEPTH,
  PRICE_SOURCES,
  parseStrategySpec,
  type Condition,
  type ConditionGroup,
  type IndicatorDef,
  type Operand,
  type RiskLevel,
  type Side,
  type StrategySpec,
  type TakeProfit,
} from "@/lib/strategy/spec";
import { NumField, NumInput, Section, Seg, SelectField } from "./fields";

const CLOSE: Operand = { type: "price", source: "close" };
const newCondition = (): Condition => ({ type: "compare", left: CLOSE, op: "crossesAbove", right: { type: "indicator", indicator: "sma", params: { period: 20 } } });
const newGroup = (): ConditionGroup => ({ type: "group", logic: "and", conditions: [newCondition()] });

/** No-code editor for a StrategySpec. */
export default function RuleBuilder({ spec, onChange }: { spec: StrategySpec; onChange: (s: StrategySpec) => void }) {
  const set = (patch: Partial<StrategySpec>) => onChange({ ...spec, ...patch });
  const sides: Side[] = spec.direction === "both" ? ["long", "short"] : [spec.direction];
  const setGroup = (kind: "entry" | "exit", side: Side, g: ConditionGroup | undefined) => {
    const next = { ...spec[kind] };
    if (g) next[side] = g;
    else delete next[side];
    set({ [kind]: next });
  };

  return (
    <div className="lab-builder">
      <label className="field">
        <span>Name</span>
        <input className="lab-name" value={spec.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <div className="field">
        <span>Direction</span>
        <Seg
          label="Direction"
          value={spec.direction}
          options={[
            { value: "long", label: "Long" },
            { value: "short", label: "Short" },
            { value: "both", label: "Both" },
          ]}
          onChange={(direction) => set({ direction })}
        />
      </div>

      {sides.map((side) => (
        <div key={side} className="lab-side">
          <Section title={`${side === "long" ? "Long" : "Short"} entry`}>
            <GroupEditor group={spec.entry[side] ?? { type: "group", logic: "and", conditions: [] }} depth={1} onChange={(g) => setGroup("entry", side, g)} />
          </Section>
          <Section
            title={`${side === "long" ? "Long" : "Short"} exit`}
            aside={
              !spec.exit[side] && (
                <button type="button" className="btn small" onClick={() => setGroup("exit", side, newGroup())}>
                  Add exit rule
                </button>
              )
            }
          >
            {spec.exit[side] ? (
              <GroupEditor group={spec.exit[side]!} depth={1} onChange={(g) => setGroup("exit", side, g)} onRemove={() => setGroup("exit", side, undefined)} />
            ) : (
              <p className="lab-hint">No exit rule: the position closes on a stop, target, or {spec.direction === "both" ? "the opposite entry" : "the end of the test"}.</p>
            )}
          </Section>
        </div>
      ))}

      <Section title="Position size">
        <SelectField
          label="Sizing"
          value={spec.sizing.type}
          options={[
            { value: "percentEquity", label: "% of equity" },
            { value: "fixed", label: "Fixed (USDT)" },
            { value: "riskPercent", label: "Risk % to stop" },
          ]}
          onChange={(type) => set({ sizing: { type, value: type === "fixed" ? 1000 : type === "riskPercent" ? 1 : 100 } })}
        />
        <NumField
          label={spec.sizing.type === "fixed" ? "Amount" : spec.sizing.type === "riskPercent" ? "Risk per trade" : "Share of equity"}
          suffix={spec.sizing.type === "fixed" ? "USDT" : "%"}
          value={spec.sizing.value}
          min={0.01}
          max={spec.sizing.type === "fixed" ? 1e12 : 100}
          step={0.01}
          onChange={(value) => set({ sizing: { ...spec.sizing, value } })}
        />
        {spec.sizing.type === "riskPercent" && !spec.risk.stopLoss && <p className="lab-hint warn">Risk sizing needs a stop loss below.</p>}
      </Section>

      <Section title="Risk management">
        <LevelEditor label="Stop loss" value={spec.risk.stopLoss} onChange={(stopLoss) => set({ risk: { ...spec.risk, stopLoss: stopLoss as RiskLevel | undefined } })} />
        <LevelEditor label="Take profit" rr value={spec.risk.takeProfit} onChange={(takeProfit) => set({ risk: { ...spec.risk, takeProfit } })} />
        <LevelEditor label="Trailing stop" value={spec.risk.trailingStop} onChange={(t) => set({ risk: { ...spec.risk, trailingStop: t as RiskLevel | undefined } })} />
      </Section>

      <SpecJson spec={spec} onChange={onChange} />
    </div>
  );
}

function GroupEditor({ group, depth, onChange, onRemove }: { group: ConditionGroup; depth: number; onChange: (g: ConditionGroup) => void; onRemove?: () => void }) {
  const setAt = (i: number, c: Condition | ConditionGroup | null) =>
    onChange({ ...group, conditions: c ? group.conditions.map((x, j) => (j === i ? c : x)) : group.conditions.filter((_, j) => j !== i) });
  return (
    <div className={`lab-group depth-${depth}`}>
      <div className="lab-group-head">
        <Seg
          label="Combine conditions"
          value={group.logic}
          options={[
            { value: "and", label: "All (AND)" },
            { value: "or", label: "Any (OR)" },
          ]}
          onChange={(logic) => onChange({ ...group, logic })}
        />
        {onRemove && (
          <button type="button" className="icon-btn small ghost" aria-label="Remove group" title="Remove group" onClick={onRemove}>
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
      {group.conditions.length === 0 && <p className="lab-hint">No conditions yet. Add one to define when this fires.</p>}
      {group.conditions.map((c, i) =>
        c.type === "group" ? (
          <GroupEditor key={i} group={c} depth={depth + 1} onChange={(g) => setAt(i, g)} onRemove={() => setAt(i, null)} />
        ) : (
          <ConditionEditor key={i} cond={c} onChange={(x) => setAt(i, x)} onRemove={() => setAt(i, null)} />
        ),
      )}
      <div className="lab-group-actions">
        <button type="button" className="btn small" onClick={() => onChange({ ...group, conditions: [...group.conditions, newCondition()] })}>
          + Condition
        </button>
        {depth < MAX_GROUP_DEPTH && (
          <button type="button" className="btn small" onClick={() => onChange({ ...group, conditions: [...group.conditions, { ...newGroup(), logic: group.logic === "and" ? "or" : "and" }] })}>
            + Group
          </button>
        )}
      </div>
    </div>
  );
}

function ConditionEditor({ cond, onChange, onRemove }: { cond: Condition; onChange: (c: Condition) => void; onRemove: () => void }) {
  const ops = [...COMPARE_OPS, "rising", "falling"] as const;
  const left = cond.type === "compare" ? cond.left : cond.operand;
  const setOp = (op: (typeof ops)[number]) => {
    if (op === "rising" || op === "falling") onChange({ type: "trend", operand: left, op, bars: cond.type === "trend" ? cond.bars : 3 });
    else onChange({ type: "compare", left, op, right: cond.type === "compare" ? cond.right : { type: "const", value: 0 } });
  };
  return (
    <div className="lab-cond">
      <OperandEditor label="Left value" operand={left} onChange={(o) => onChange(cond.type === "compare" ? { ...cond, left: o } : { ...cond, operand: o })} />
      <div className="lab-cond-op">
        <select className="input" aria-label="Operator" value={cond.op} onChange={(e) => setOp(e.target.value as (typeof ops)[number])}>
          {ops.map((op) => (
            <option key={op} value={op}>
              {OP_LABELS[op]}
            </option>
          ))}
        </select>
        {cond.type === "trend" && (
          <>
            <NumInput label="Bars" value={cond.bars} min={1} max={100} onChange={(bars) => onChange({ ...cond, bars })} />
            <span className="lab-unit">bars</span>
          </>
        )}
        <button type="button" className="icon-btn small ghost lab-remove" aria-label="Remove condition" title="Remove condition" onClick={onRemove}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {cond.type === "compare" && <OperandEditor label="Right value" operand={cond.right} onChange={(right) => onChange({ ...cond, right })} />}
    </div>
  );
}

const operandKey = (o: Operand) => (o.type === "price" ? `price:${o.source}` : o.type === "const" ? "const" : `ind:${o.indicator}`);

function fromKey(key: string, prev: Operand): Operand {
  const [kind, id] = key.split(":");
  if (kind === "const") return { type: "const", value: prev.type === "const" ? prev.value : 0 };
  if (kind === "price") return { type: "price", source: id as Extract<Operand, { type: "price" }>["source"] };
  const def: IndicatorDef = INDICATORS[id as keyof typeof INDICATORS];
  return { type: "indicator", indicator: id as keyof typeof INDICATORS, params: Object.fromEntries(def.params.map((p) => [p.key, p.default])) };
}

function OperandEditor({ label, operand, onChange }: { label: string; operand: Operand; onChange: (o: Operand) => void }) {
  return (
    <div className="lab-operand" role="group" aria-label={label}>
      <select className="input lab-operand-kind" aria-label={`${label}: type`} value={operandKey(operand)} onChange={(e) => onChange(fromKey(e.target.value, operand))}>
        <optgroup label="Price">
          {PRICE_SOURCES.map((s) => (
            <option key={s} value={`price:${s}`}>
              {s}
            </option>
          ))}
        </optgroup>
        <optgroup label="Value">
          <option value="const">Number</option>
        </optgroup>
        <optgroup label="Indicator">
          {INDICATOR_IDS.map((id) => (
            <option key={id} value={`ind:${id}`}>
              {INDICATORS[id].label}
            </option>
          ))}
        </optgroup>
      </select>
      {operand.type === "const" && <NumInput label={`${label}: number`} value={operand.value} min={-1e12} max={1e12} step={0.0001} onChange={(value) => onChange({ ...operand, value })} />}
      {operand.type === "indicator" && <IndicatorParams label={label} operand={operand} onChange={onChange} />}
      {operand.type !== "const" && (
        <label className="lab-offset" title="Bars ago (0 = current bar)">
          <span aria-hidden>ago</span>
          <NumInput label={`${label}: bars ago`} value={operand.offset ?? 0} min={0} max={500} onChange={(v) => onChange({ ...operand, offset: v || undefined })} />
        </label>
      )}
    </div>
  );
}

type IndicatorOperand = Extract<Operand, { type: "indicator" }>;

function IndicatorParams({ label, operand, onChange }: { label: string; operand: IndicatorOperand; onChange: (o: Operand) => void }) {
  const def: IndicatorDef = INDICATORS[operand.indicator];
  return (
    <>
      {def.params.map((p) => (
        <NumInput
          key={p.key}
          label={`${label}: ${p.label}`}
          value={operand.params[p.key] ?? p.default}
          min={p.min}
          max={p.max}
          step={p.step}
          onChange={(v) => onChange({ ...operand, params: { ...operand.params, [p.key]: v } })}
        />
      ))}
      {def.outputs.length > 1 && (
        <select className="input" aria-label={`${label}: output`} value={operand.output ?? def.outputs[0].key} onChange={(e) => onChange({ ...operand, output: e.target.value })}>
          {def.outputs.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {def.sourced && (
        <select className="input" aria-label={`${label}: source`} title="Source" value={operand.source ?? "close"} onChange={(e) => onChange({ ...operand, source: e.target.value as IndicatorOperand["source"] })}>
          {PRICE_SOURCES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

function LevelEditor({ label, value, rr = false, onChange }: { label: string; value: TakeProfit | undefined; rr?: boolean; onChange: (v: TakeProfit | undefined) => void }) {
  const kind = value?.type ?? "off";
  const options = [
    { value: "off", label: "Off" },
    { value: "percent", label: "Percent" },
    { value: "atr", label: "ATR multiple" },
    ...(rr ? [{ value: "rr", label: "Risk multiple (R)" }] : []),
  ] as const;
  return (
    <div className="lab-level">
      <SelectField
        label={label}
        value={kind}
        options={options}
        onChange={(t) => onChange(t === "off" ? undefined : t === "atr" ? { type: "atr", period: 14, mult: 2 } : t === "rr" ? { type: "rr", value: 2 } : { type: "percent", value: 2 })}
      />
      {value?.type === "percent" && <NumField label="Distance" suffix="%" value={value.value} min={0.01} max={1000} step={0.01} onChange={(v) => onChange({ ...value, value: v })} />}
      {value?.type === "rr" && <NumField label="Target" suffix="× stop distance" value={value.value} min={0.1} max={100} step={0.1} onChange={(v) => onChange({ ...value, value: v })} />}
      {value?.type === "atr" && (
        <>
          <NumField label="ATR multiple" value={value.mult} min={0.1} max={100} step={0.1} onChange={(mult) => onChange({ ...value, mult })} />
          <NumField label="ATR length" value={value.period} min={1} max={1000} onChange={(period) => onChange({ ...value, period })} />
        </>
      )}
    </div>
  );
}

/** Copy the spec as JSON, or paste one (validated) to replace it. */
function SpecJson({ spec, onChange }: { spec: StrategySpec; onChange: (s: StrategySpec) => void }) {
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const apply = () => {
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      setErrors(["Not valid JSON."]);
      return;
    }
    const r = parseStrategySpec(input);
    if (r.ok) {
      onChange(r.spec);
      setText("");
      setErrors([]);
    } else setErrors(r.errors);
  };
  return (
    <details className="lab-details">
      <summary>StrategySpec JSON</summary>
      <div className="lab-json">
        <button
          type="button"
          className="btn small"
          onClick={() => {
            navigator.clipboard?.writeText(JSON.stringify(spec, null, 2)).then(
              () => setCopied(true),
              () => setText(JSON.stringify(spec, null, 2)),
            );
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "Copied" : "Copy JSON"}
        </button>
        <textarea className="input lab-code small" aria-label="Paste a StrategySpec JSON" placeholder='Paste a spec, e.g. {"version":1,...}' value={text} onChange={(e) => setText(e.target.value)} rows={5} spellCheck={false} />
        <button type="button" className="btn small" disabled={!text.trim()} onClick={apply}>
          Load JSON
        </button>
        {errors.length > 0 && (
          <ul className="lab-errors" role="alert">
            {errors.slice(0, 8).map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
