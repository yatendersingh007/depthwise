"use client";

import { useMemo } from "react";
import { useWorkspace } from "@/lib/workspace";
import { formatPct } from "@/lib/format";
import { RANK_METRICS, score, type Metrics, type RankMetric } from "@/lib/strategy/metrics";
import { MAX_COMBOS, applyParams, comboCount, listTunables, type Combo, type ParamRange, type Tunable } from "@/lib/strategy/optimizer";
import { workerCount } from "@/lib/strategy/runner";
import type { BatchRow } from "@/lib/strategy/walkforward";
import { cancel, runOptimize } from "./actions";
import { NumField, NumInput, ProgressBar, Section, SelectField } from "./fields";
import { heat } from "./Report";
import { currentSource, updatePrefs, useLab, type LabPrefs } from "./store";

const MAX_PARAMS = 3;
const TABLE_ROWS = 100;

/** Applies an optimizer combination to the strategy being edited. */
export function applyCombo(prefs: LabPrefs, combo: Combo): boolean {
  try {
    const next = applyParams(currentSource(prefs), combo);
    updatePrefs(next.kind === "rules" ? { spec: next.spec } : { script: next.script });
    return true;
  } catch {
    return false;
  }
}

const defaultRange = (t: Tunable): ParamRange => {
  const span = t.step >= 1 ? Math.max(1, Math.round(t.value / 2)) : Math.max(t.step, Number((t.value / 2).toFixed(2)));
  const from = Math.max(t.min, Number((t.value - span).toFixed(4)));
  const to = Math.min(t.max, Number((t.value + span).toFixed(4)));
  const step = t.step >= 1 ? Math.max(1, Math.round((to - from) / 6)) : Number(Math.max(t.step, (to - from) / 6).toFixed(2));
  return { path: t.path, label: t.label, from, to, step };
};

const fmtMetric = (m: Metrics, key: RankMetric) => {
  const v = m[key];
  if (v == null || !Number.isFinite(v)) return v === Infinity ? "∞" : "--";
  return key.endsWith("Pct") || key === "winRate" ? formatPct(v, key !== "winRate" && key !== "maxDrawdownPct") : v.toFixed(2);
};

/** Shared parameter-range picker (also used by walk-forward). */
export function RangePicker({ prefs }: { prefs: LabPrefs }) {
  const tunables = useMemo(() => listTunables(currentSource(prefs)), [prefs]);
  const ranges = prefs.ranges.filter((r) => tunables.some((t) => t.path === r.path));
  const count = comboCount(ranges);
  const setRange = (path: string, patch: Partial<ParamRange> | null, t?: Tunable) =>
    updatePrefs((p) => {
      const rest = p.ranges.filter((r) => r.path !== path && tunables.some((x) => x.path === r.path));
      if (patch === null) return { ranges: rest };
      const prev = p.ranges.find((r) => r.path === path) ?? defaultRange(t!);
      return { ranges: [...rest, { ...prev, ...patch }].sort((a, b) => tunables.findIndex((x) => x.path === a.path) - tunables.findIndex((x) => x.path === b.path)) };
    });

  if (tunables.length === 0) return <div className="empty-state">This strategy has no numbers to tune. Add an indicator, a threshold or a script parameter.</div>;
  return (
    <Section
      title="Parameters"
      aside={
        <span className={`badge ${count > MAX_COMBOS ? "badge-down" : count ? "badge-accent" : ""}`}>
          {count.toLocaleString()} / {MAX_COMBOS.toLocaleString()} runs
        </span>
      }
    >
      <ul className="lab-tunables">
        {tunables.map((t) => {
          const r = ranges.find((x) => x.path === t.path);
          const disabled = !r && ranges.length >= MAX_PARAMS;
          return (
            <li key={t.path} className={r ? "on" : ""}>
              <label className="lab-tunable-name">
                <input type="checkbox" checked={!!r} disabled={disabled} onChange={(e) => setRange(t.path, e.target.checked ? {} : null, t)} />
                <span>{t.label}</span>
                <em className="num">{t.value}</em>
              </label>
              {r && (
                <div className="lab-range">
                  <NumInput label={`${t.label} from`} value={r.from} min={t.min} max={t.max} step={t.step >= 1 ? 1 : 0.0001} onChange={(from) => setRange(t.path, { from })} />
                  <span aria-hidden>→</span>
                  <NumInput label={`${t.label} to`} value={r.to} min={t.min} max={t.max} step={t.step >= 1 ? 1 : 0.0001} onChange={(to) => setRange(t.path, { to })} />
                  <span aria-hidden>step</span>
                  <NumInput label={`${t.label} step`} value={r.step} min={t.step >= 1 ? 1 : 0.0001} max={1e9} step={t.step >= 1 ? 1 : 0.0001} onChange={(step) => setRange(t.path, { step })} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {ranges.length >= MAX_PARAMS && <p className="lab-hint">Up to {MAX_PARAMS} parameters at a time.</p>}
    </Section>
  );
}

export function MetricFields({ prefs }: { prefs: LabPrefs }) {
  return (
    <>
      <SelectField label="Rank by" value={prefs.metric} options={RANK_METRICS.map((m) => ({ value: m.key, label: m.label }))} onChange={(metric) => updatePrefs({ metric })} />
      <NumField label="Min trades" value={prefs.minTrades} min={0} max={10_000} onChange={(minTrades) => updatePrefs({ minTrades })} />
    </>
  );
}

export default function OptimizerPanel({ symbols }: { symbols: string[] }) {
  const ws = useWorkspace();
  const { prefs, optimize: task } = useLab();
  const busy = task.status === "loading" || task.status === "running";

  return (
    <div className="lab-split">
      <div className="lab-col lab-col-form">
        <RangePicker prefs={prefs} />
        <Section title="Search">
          <MetricFields prefs={prefs} />
          <p className="lab-hint">Grid search on {workerCount()} background worker{workerCount() > 1 ? "s" : ""}. Rows below the minimum trade count are ranked last.</p>
          <div className="lab-actions">
            {busy ? (
              <button type="button" className="btn" onClick={() => cancel("optimize")}>
                Cancel
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={() => runOptimize(symbols, ws.interval)}>
                Run optimizer
              </button>
            )}
          </div>
        </Section>
      </div>
      <div className="lab-col lab-col-results" aria-live="polite">
        {task.status === "idle" && <div className="empty-state">Tick up to {MAX_PARAMS} parameters, set their ranges, and run the optimizer to compare every combination.</div>}
        {busy && <ProgressBar done={task.done} total={task.total} label={task.label} />}
        {task.status === "error" && <div className="tester-msg error" role="alert">{task.message}</div>}
        {task.status === "done" && (
          <OptimizeResults
            rows={task.value.rows}
            ranges={task.value.ranges}
            metric={task.value.metric}
            minTrades={prefs.minTrades}
            onApply={(combo) => {
              const ok = applyCombo(prefs, combo);
              ws.notify(ok ? { kind: "fill", title: "Parameters applied", body: "The strategy now uses the selected combination." } : { kind: "error", title: "Couldn't apply", body: "The strategy changed since this run. Run the optimizer again." });
            }}
          />
        )}
      </div>
    </div>
  );
}

function OptimizeResults({ rows, ranges, metric, minTrades, onApply }: { rows: BatchRow[]; ranges: ParamRange[]; metric: RankMetric; minTrades: number; onApply: (c: Combo) => void }) {
  const sorted = useMemo(() => {
    const valid = (r: BatchRow) => r.metrics.trades >= minTrades;
    return [...rows].sort((a, b) => Number(valid(b)) - Number(valid(a)) || score(b.metrics, metric) - score(a.metrics, metric));
  }, [rows, metric, minTrades]);
  const metricLabel = RANK_METRICS.find((m) => m.key === metric)!.label;
  if (rows.length === 0) return <div className="empty-state">No results.</div>;
  return (
    <>
      {ranges.length === 2 && <Heatmap rows={rows} ranges={ranges} metric={metric} metricLabel={metricLabel} onApply={onApply} />}
      <div className="trades">
        <table>
          <caption className="sr-only">Optimizer results ranked by {metricLabel}</caption>
          <thead>
            <tr>
              <th>#</th>
              {ranges.map((r) => (
                <th key={r.path} className="num-col" title={r.label}>
                  {r.label.split(": ").pop()}
                </th>
              ))}
              <th className="num-col">{metricLabel}</th>
              <th className="num-col">Net %</th>
              <th className="num-col">Max DD</th>
              <th className="num-col">Trades</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sorted.slice(0, TABLE_ROWS).map((row, i) => (
              <tr key={i} className={row.metrics.trades < minTrades ? "lab-dim" : ""}>
                <td>{i + 1}</td>
                {ranges.map((r) => (
                  <td key={r.path} className="num-col">
                    {row.combo[r.path]}
                  </td>
                ))}
                <td className="num-col">{fmtMetric(row.metrics, metric)}</td>
                <td className={`num-col ${row.metrics.netProfitPct >= 0 ? "up" : "down"}`}>{formatPct(row.metrics.netProfitPct)}</td>
                <td className="num-col">{formatPct(-row.metrics.maxDrawdownPct)}</td>
                <td className="num-col">{row.metrics.trades}</td>
                <td>
                  <button type="button" className="btn small" onClick={() => onApply(row.combo)}>
                    Apply
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Heatmap({ rows, ranges, metric, metricLabel, onApply }: { rows: BatchRow[]; ranges: ParamRange[]; metric: RankMetric; metricLabel: string; onApply: (c: Combo) => void }) {
  const [xr, yr] = ranges;
  const xs = [...new Set(rows.map((r) => r.combo[xr.path]))].sort((a, b) => a - b);
  const ys = [...new Set(rows.map((r) => r.combo[yr.path]))].sort((a, b) => b - a);
  const byKey = new Map(rows.map((r) => [`${r.combo[xr.path]}|${r.combo[yr.path]}`, r]));
  const scores = rows.map((r) => score(r.metrics, metric)).filter(Number.isFinite);
  const lo = Math.min(...scores);
  const hi = Math.max(...scores);
  const short = (r: ParamRange) => r.label.split(": ").pop();
  return (
    <figure className="lab-heatmap" aria-label={`${metricLabel} by ${short(xr)} and ${short(yr)}`}>
      <figcaption className="lab-hint">
        {metricLabel}: {short(yr)} (rows) × {short(xr)} (columns). Select a cell to apply it.
      </figcaption>
      <div className="lab-heat-grid" style={{ gridTemplateColumns: `auto repeat(${xs.length}, minmax(44px, 1fr))` }}>
        <span />
        {xs.map((x) => (
          <span key={x} className="lab-heat-axis num">
            {x}
          </span>
        ))}
        {ys.map((y) => (
          <div key={y} className="lab-heat-row">
            <span className="lab-heat-axis num">{y}</span>
            {xs.map((x) => {
              const row = byKey.get(`${x}|${y}`);
              if (!row) return <span key={x} />;
              const s = score(row.metrics, metric);
              const t = Number.isFinite(s) && hi > lo ? (s - lo) / (hi - lo) : 0.5;
              return (
                <button
                  key={x}
                  type="button"
                  className="lab-heat-cell num"
                  style={heat(t - 0.5, 0.5)}
                  aria-label={`${short(xr)} ${x}, ${short(yr)} ${y}: ${metricLabel} ${fmtMetric(row.metrics, metric)}, ${row.metrics.trades} trades`}
                  title={`${fmtMetric(row.metrics, metric)} · ${row.metrics.trades} trades`}
                  onClick={() => onApply(row.combo)}
                >
                  {fmtMetric(row.metrics, metric)}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </figure>
  );
}
