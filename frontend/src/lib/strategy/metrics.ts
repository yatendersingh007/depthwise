import type { EngineResult, EquityPoint, Trade } from "./engine";

const YEAR_SECONDS = 365.25 * 86400;

export interface Metrics {
  netProfit: number;
  netProfitPct: number;
  /** Compound annual growth rate, percent. Null for runs shorter than a day. */
  cagrPct: number | null;
  /** Annualized, risk-free rate 0, from per-bar returns. */
  sharpe: number | null;
  sortino: number | null;
  /** CAGR / max drawdown. */
  calmar: number | null;
  maxDrawdown: number;
  maxDrawdownPct: number;
  /** Share of bars with a position open, percent. */
  exposurePct: number;
  trades: number;
  winRate: number;
  profitFactor: number;
  avgTradePct: number;
  /** Average P&L per trade in quote currency. */
  expectancy: number;
  avgBarsInTrade: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  largestWin: number;
  largestLoss: number;
  fees: number;
  slippage: number;
  buyHoldPct: number;
}

/** Metric keys the optimizer can rank by; `lowerIsBetter` flips the sort. */
export const RANK_METRICS = [
  { key: "netProfitPct", label: "Net profit %" },
  { key: "sharpe", label: "Sharpe" },
  { key: "sortino", label: "Sortino" },
  { key: "calmar", label: "Calmar" },
  { key: "cagrPct", label: "CAGR %" },
  { key: "profitFactor", label: "Profit factor" },
  { key: "winRate", label: "Win rate" },
  { key: "maxDrawdownPct", label: "Max drawdown %", lowerIsBetter: true },
] as const satisfies readonly { key: keyof Metrics; label: string; lowerIsBetter?: boolean }[];

export type RankMetric = (typeof RANK_METRICS)[number]["key"];

/** A comparable score for `metric` (higher is better; undefined metrics rank last). */
export function score(m: Metrics, metric: RankMetric): number {
  const v = m[metric];
  if (v == null || Number.isNaN(v)) return -Infinity;
  const def = RANK_METRICS.find((r) => r.key === metric);
  return def && "lowerIsBetter" in def ? -v : v;
}

export function computeMetrics(r: EngineResult, intervalSec: number): Metrics {
  const { equity, trades, capital } = r;
  const final = equity.length ? equity[equity.length - 1].value : capital;

  let peak = capital;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  let prev = capital;
  let sum = 0;
  let sumSq = 0;
  let downSq = 0;
  for (const { value } of equity) {
    peak = Math.max(peak, value);
    if (peak - value > maxDrawdown) maxDrawdown = peak - value;
    if (peak > 0) maxDrawdownPct = Math.max(maxDrawdownPct, ((peak - value) / peak) * 100);
    const ret = prev > 0 ? value / prev - 1 : 0;
    sum += ret;
    sumSq += ret * ret;
    if (ret < 0) downSq += ret * ret;
    prev = value;
  }

  const n = equity.length;
  const barsPerYear = YEAR_SECONDS / intervalSec;
  const mean = n ? sum / n : 0;
  const sd = n > 1 ? Math.sqrt(Math.max(0, (sumSq - n * mean * mean) / (n - 1))) : 0;
  const downside = n ? Math.sqrt(downSq / n) : 0;
  const sharpe = sd > 0 ? (mean / sd) * Math.sqrt(barsPerYear) : null;
  const sortino = downside > 0 ? (mean / downside) * Math.sqrt(barsPerYear) : null;

  const years = n > 1 ? (equity[n - 1].time - equity[0].time + intervalSec) / YEAR_SECONDS : 0;
  const cagrPct = years >= 1 / 365 ? (final > 0 ? ((final / capital) ** (1 / years) - 1) * 100 : -100) : null;
  const calmar = cagrPct != null && maxDrawdownPct > 0 ? cagrPct / maxDrawdownPct : null;

  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let bars = 0;
  let streakW = 0;
  let streakL = 0;
  let maxW = 0;
  let maxL = 0;
  let largestWin = 0;
  let largestLoss = 0;
  for (const t of [...trades].sort((a, b) => a.exitTime - b.exitTime)) {
    bars += t.bars;
    if (t.pnl > 0) {
      grossProfit += t.pnl;
      wins++;
      streakW++;
      streakL = 0;
      largestWin = Math.max(largestWin, t.pnl);
    } else {
      grossLoss -= t.pnl;
      streakL++;
      streakW = 0;
      largestLoss = Math.min(largestLoss, t.pnl);
    }
    maxW = Math.max(maxW, streakW);
    maxL = Math.max(maxL, streakL);
  }
  const count = trades.length;
  const bench = r.benchmark;

  return {
    netProfit: final - capital,
    netProfitPct: ((final - capital) / capital) * 100,
    cagrPct,
    sharpe,
    sortino,
    calmar,
    maxDrawdown,
    maxDrawdownPct,
    exposurePct: n ? (r.exposedBars / n) * 100 : 0,
    trades: count,
    winRate: count ? (wins / count) * 100 : 0,
    profitFactor: grossLoss === 0 ? (grossProfit > 0 ? Infinity : 0) : grossProfit / grossLoss,
    avgTradePct: count ? trades.reduce((s, t) => s + t.pnlPct, 0) / count : 0,
    expectancy: count ? (grossProfit - grossLoss) / count : 0,
    avgBarsInTrade: count ? bars / count : 0,
    maxConsecutiveWins: maxW,
    maxConsecutiveLosses: maxL,
    largestWin,
    largestLoss,
    fees: r.fees,
    slippage: r.slippage,
    buyHoldPct: bench.length ? (bench[bench.length - 1].value / capital - 1) * 100 : 0,
  };
}

/** Percent below the running peak at each point (0 or negative). */
export function drawdownSeries(equity: EquityPoint[], capital: number): EquityPoint[] {
  let peak = capital;
  return equity.map(({ time, value }) => {
    peak = Math.max(peak, value);
    return { time, value: peak > 0 ? (value / peak - 1) * 100 : 0 };
  });
}

export interface MonthlyRow {
  year: number;
  /** Return per calendar month (UTC) in percent; null where the run has no data. */
  months: (number | null)[];
  total: number;
}

/** Calendar-month returns from month-end equity, compounding into a yearly total. */
export function monthlyReturns(equity: EquityPoint[], capital: number): MonthlyRow[] {
  const rows = new Map<number, MonthlyRow>();
  let base = capital;
  let key = -1;
  let lastValue = capital;
  const flush = () => {
    if (key < 0) return;
    const year = Math.floor(key / 12);
    const row = rows.get(year) ?? { year, months: new Array(12).fill(null), total: 0 };
    row.months[key % 12] = base > 0 ? (lastValue / base - 1) * 100 : 0;
    rows.set(year, row);
    base = lastValue;
  };
  for (const { time, value } of equity) {
    const d = new Date(time * 1000);
    const k = d.getUTCFullYear() * 12 + d.getUTCMonth();
    if (k !== key) {
      flush();
      key = k;
    }
    lastValue = value;
  }
  flush();
  for (const row of rows.values()) {
    row.total = (row.months.reduce<number>((acc, m) => (m == null ? acc : acc * (1 + m / 100)), 1) - 1) * 100;
  }
  return [...rows.values()].sort((a, b) => b.year - a.year);
}

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Trades as CSV (ISO UTC times), one row per trade. */
export function tradesToCsv(trades: Trade[]): string {
  const head = ["#", "symbol", "side", "entry_time", "entry_price", "exit_time", "exit_price", "exit_reason", "qty", "pnl", "pnl_pct", "fees", "bars"];
  const iso = (t: number) => new Date(t * 1000).toISOString();
  const rows = trades.map((t, i) =>
    [i + 1, t.symbol, t.side, iso(t.entryTime), t.entryPrice, iso(t.exitTime), t.exitPrice, t.exitReason, t.qty, t.pnl.toFixed(4), t.pnlPct.toFixed(4), t.fees.toFixed(4), t.bars]
      .map(csvCell)
      .join(","),
  );
  return [head.join(","), ...rows].join("\n");
}
