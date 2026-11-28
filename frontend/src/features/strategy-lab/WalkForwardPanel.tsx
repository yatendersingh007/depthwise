"use client";

import { useWorkspace } from "@/lib/workspace";
import { formatPct, formatTime } from "@/lib/format";
import { RANK_METRICS } from "@/lib/strategy/metrics";
import type { WalkForwardResult } from "@/lib/strategy/walkforward";
import { cancel, runWalkForward } from "./actions";
import { NumField, ProgressBar, Section } from "./fields";
import { MetricFields, RangePicker } from "./OptimizerPanel";
import { StatsGrid } from "./Report";
import ResultChart from "./ResultChart";
import { updatePrefs, useLab } from "./store";
import type { ParamRange } from "@/lib/strategy/optimizer";

export default function WalkForwardPanel({ symbols }: { symbols: string[] }) {
  const ws = useWorkspace();
  const { prefs, walk: task } = useLab();
  const busy = task.status === "loading" || task.status === "running";

  return (
    <div className="lab-split">
      <div className="lab-col lab-col-form">
        <Section title="Windows">
          <NumField label="Folds" value={prefs.folds} min={2} max={12} onChange={(folds) => updatePrefs({ folds })} />
          <NumField label="In-sample" suffix="% of window" value={prefs.isPct} min={50} max={90} onChange={(isPct) => updatePrefs({ isPct })} />
          <MetricFields prefs={prefs} />
          <p className="lab-hint">
            Each fold optimizes on its in-sample bars, then trades the winner on the next, unseen out-of-sample bars. Only out-of-sample results are
            combined below.
          </p>
          <div className="lab-actions">
            {busy ? (
              <button type="button" className="btn" onClick={() => cancel("walk")}>
                Cancel
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={() => runWalkForward(symbols, ws.interval)}>
                Run walk-forward
              </button>
            )}
          </div>
        </Section>
        <RangePicker prefs={prefs} />
      </div>
      <div className="lab-col lab-col-results" aria-live="polite">
        {task.status === "idle" && <div className="empty-state">Pick parameter ranges and run a walk-forward test to see how optimized settings hold up on data they never saw.</div>}
        {busy && <ProgressBar done={task.done} total={task.total} label={task.label} />}
        {task.status === "error" && (
          <div className="tester-msg error" role="alert">
            {task.message}
          </div>
        )}
        {task.status === "done" && <WalkResults r={task.value} ranges={prefs.ranges} metricLabel={RANK_METRICS.find((m) => m.key === prefs.metric)?.label ?? ""} />}
      </div>
    </div>
  );
}

function WalkResults({ r, ranges, metricLabel }: { r: WalkForwardResult; ranges: ParamRange[]; metricLabel: string }) {
  const short = (path: string) => ranges.find((x) => x.path === path)?.label.split(": ").pop() ?? path.split("/").slice(-2).join(".");
  return (
    <>
      <div className="lab-wf-head">
        <span className={`badge ${r.efficiency == null ? "" : r.efficiency >= 0.5 ? "badge-up" : "badge-down"}`} title="Out-of-sample CAGR ÷ in-sample CAGR">
          Walk-forward efficiency {r.efficiency == null ? "--" : `${(r.efficiency * 100).toFixed(0)}%`}
        </span>
        <span className="lab-hint">Ranked by {metricLabel}</span>
      </div>
      <StatsGrid m={r.metrics} compact />
      <ResultChart equity={r.combined.equity} benchmark={r.combined.benchmark} capital={r.combined.capital} label="Out-of-sample equity" trades={r.combined.trades} open={r.combined.open} />
      <div className="trades">
        <table>
          <caption className="sr-only">Walk-forward folds</caption>
          <thead>
            <tr>
              <th>Fold</th>
              <th>Out-of-sample window</th>
              <th>Best parameters</th>
              <th className="num-col">IS net</th>
              <th className="num-col">OOS net</th>
              <th className="num-col">OOS trades</th>
            </tr>
          </thead>
          <tbody>
            {r.folds.map((f, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>
                  {formatTime(f.window.oosStart)} to {formatTime(f.window.oosEnd)}
                </td>
                <td className="lab-params">
                  {Object.entries(f.best)
                    .map(([path, v]) => `${short(path)}=${v}`)
                    .join(", ")}
                </td>
                <td className={`num-col ${f.inSample.netProfitPct >= 0 ? "up" : "down"}`}>{formatPct(f.inSample.netProfitPct)}</td>
                <td className={`num-col ${f.outOfSample.netProfitPct >= 0 ? "up" : "down"}`}>{formatPct(f.outOfSample.netProfitPct)}</td>
                <td className="num-col">{f.outOfSample.trades}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
