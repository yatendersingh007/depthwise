import type { EquityPoint } from "./engine";
import type { Metrics } from "./metrics";

/**
 * Pin & compare (strategy-35): a pinned run (A) next to the current one (B), as a table of key
 * metrics with the difference and which run did better, plus both equity curves in percent.
 */

export type CompareFormat = "pct" | "ratio" | "count" | "money";

export interface CompareMetric {
  key: string;
  label: string;
  format: CompareFormat;
  /** A smaller value is better (drawdown, costs). */
  lowerIsBetter?: boolean;
  get(m: Metrics, capital: number): number | null;
}

export const COMPARE_METRICS: readonly CompareMetric[] = [
  { key: "netProfitPct", label: "Net return", format: "pct", get: (m) => m.netProfitPct },
  { key: "vsHold", label: "vs buy & hold", format: "pct", get: (m) => m.netProfitPct - m.buyHoldPct },
  { key: "cagrPct", label: "CAGR", format: "pct", get: (m) => m.cagrPct },
  { key: "maxDrawdownPct", label: "Max drawdown", format: "pct", lowerIsBetter: true, get: (m) => m.maxDrawdownPct },
  { key: "sharpe", label: "Sharpe", format: "ratio", get: (m) => m.sharpe },
  { key: "sortino", label: "Sortino", format: "ratio", get: (m) => m.sortino },
  { key: "winRate", label: "Win rate", format: "pct", get: (m) => m.winRate },
  { key: "profitFactor", label: "Profit factor", format: "ratio", get: (m) => m.profitFactor },
  { key: "trades", label: "Closed trades", format: "count", get: (m) => m.trades },
  { key: "exposurePct", label: "Exposure", format: "pct", get: (m) => m.exposurePct },
  { key: "costs", label: "Costs (% of capital)", format: "pct", lowerIsBetter: true, get: (m, capital) => costsPct(m, capital) },
];

export interface CompareRow {
  key: string;
  label: string;
  format: CompareFormat;
  a: number | null;
  b: number | null;
  /** b − a; null when either is missing or not finite. */
  diff: number | null;
  /** Which run did better on this metric; null when equal or not comparable (counts are neutral). */
  better: "a" | "b" | null;
}

/** Commission, slippage and funding as a percent of the starting capital (so different capitals compare). */
export const costsPct = (m: Metrics, capital: number) => (capital > 0 ? ((m.fees + m.slippage + m.funding) / capital) * 100 : null);

export function compareRows(a: Metrics, b: Metrics, capitalA: number, capitalB: number): CompareRow[] {
  return COMPARE_METRICS.map((def) => {
    const va = def.get(a, capitalA);
    const vb = def.get(b, capitalB);
    const finite = (v: number | null) => v != null && Number.isFinite(v);
    const diff = finite(va) && finite(vb) ? vb! - va! : null;
    let better: CompareRow["better"] = null;
    if (def.format !== "count") {
      if (va != null && vb != null && va !== vb) {
        // Infinity (profit factor with no losses) still ranks above any finite value.
        const bWins = def.lowerIsBetter ? vb < va : vb > va;
        better = bWins ? "b" : "a";
      } else if (va == null && vb != null) better = "b";
      else if (vb == null && va != null) better = "a";
    }
    return { key: def.key, label: def.label, format: def.format, a: va, b: vb, diff, better };
  });
}

/** Equity as percent return on its own starting capital, so runs with different capital overlay. */
export const toReturnPct = (equity: readonly EquityPoint[], capital: number): EquityPoint[] =>
  capital > 0 ? equity.map((p) => ({ time: p.time, value: (p.value / capital - 1) * 100 })) : [];
