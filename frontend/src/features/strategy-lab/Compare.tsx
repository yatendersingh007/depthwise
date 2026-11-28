"use client";

import { useMemo } from "react";
import { compareRows, type CompareRow } from "@/lib/strategy/compare";
import type { EquityPoint } from "@/lib/strategy/engine";
import type { Metrics } from "@/lib/strategy/metrics";
import { formatPct, formatTime } from "@/lib/format";
import { intervalLabel } from "@/lib/types";
import { AssumptionsCard, profitFactorText } from "./Report";
import ResultChart from "./ResultChart";
import { pinRun, type PinnedRun } from "./store";

const show = (r: CompareRow, v: number | null) => {
  if (v == null) return "--";
  if (r.key === "profitFactor") return profitFactorText(v);
  if (r.format === "pct") return formatPct(v, r.key !== "winRate" && r.key !== "exposurePct" && r.key !== "maxDrawdownPct" && r.key !== "costs");
  if (r.format === "count") return v.toLocaleString();
  return Number.isFinite(v) ? v.toFixed(2) : "--";
};

const showDiff = (r: CompareRow) => {
  if (r.diff == null) return "--";
  if (r.format === "pct") return `${r.diff > 0 ? "+" : ""}${r.diff.toFixed(2)} pts`;
  if (r.format === "count") return `${r.diff > 0 ? "+" : ""}${r.diff.toLocaleString()}`;
  return `${r.diff > 0 ? "+" : ""}${r.diff.toFixed(2)}`;
};

/**
 * Pinned run A against the current run B (strategy-35): key metrics side by side with the change
 * and which run did better, and both equity curves in percent return so different capitals and
 * ranges line up.
 */
export default function CompareView({ pinned, current }: { pinned: PinnedRun; current: { label: string; metrics: Metrics; equity: EquityPoint[]; benchmark: EquityPoint[]; capital: number } }) {
  const rows = useMemo(() => compareRows(pinned.metrics, current.metrics, pinned.capital, current.capital), [pinned, current]);
  const compareLine = useMemo(() => ({ equity: pinned.equity, capital: pinned.capital, label: `A: ${pinned.label}` }), [pinned]);
  const wins = { a: rows.filter((r) => r.better === "a").length, b: rows.filter((r) => r.better === "b").length };
  return (
    <div className="lab-compare">
      <div className="lab-compare-head">
        <p className="lab-hint" role="status">
          <strong>A</strong> {pinned.label} · {pinned.symbols.join(", ")} · {intervalLabel(pinned.interval)} · pinned {formatTime(pinned.pinnedAt)}
          <br />
          <strong>B</strong> {current.label} (current run). B is ahead on {wins.b} of {wins.a + wins.b} compared metrics.
        </p>
        <button type="button" className="btn small" onClick={() => pinRun(null)}>
          Unpin A
        </button>
      </div>
      <div className="trades lab-compare-table">
        <table>
          <caption className="sr-only">Pinned run A against the current run B</caption>
          <thead>
            <tr>
              <th scope="col">Metric</th>
              <th scope="col" className="num-col">
                A (pinned)
              </th>
              <th scope="col" className="num-col">
                B (current)
              </th>
              <th scope="col" className="num-col">
                B − A
              </th>
              <th scope="col">Better</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">{r.label}</th>
                <td className="num-col">{show(r, r.a)}</td>
                <td className="num-col">{show(r, r.b)}</td>
                <td className="num-col">{showDiff(r)}</td>
                <td>{r.better ? <span className={`badge ${r.better === "b" ? "badge-accent" : ""}`}>{r.better === "a" ? "A" : "B"}</span> : <span className="lab-hint">Even</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ResultChart equity={current.equity} benchmark={current.benchmark} capital={current.capital} label="Equity of A and B, percent return" compare={compareLine} />
      <AssumptionsCard items={pinned.assumptions} title="A's assumptions" note="What the pinned run assumed; B's are in the Assumptions zone." />
    </div>
  );
}
