import type { Assumption } from "./assumptions";
import { EXIT_LABELS } from "./describe";
import type { EngineResult, EquityPoint, OpenTrade, Trade } from "./engine";

const YEAR_SECONDS = 365.25 * 86400;

/**
 * Closed-trade statistics for one side (or both). Ratios are null when they are
 * undefined (no trades), so the UI never shows NaN. `profitFactor` is Infinity
 * only when there are winning trades and no losing ones.
 */
export interface TradeStats {
  trades: number;
  wins: number;
  losses: number;
  /** Percent of closed trades with a positive P&L; null without trades. */
  winRate: number | null;
  grossProfit: number;
  grossLoss: number;
  /** Sum of closed-trade P&L (after commission). */
  netProfit: number;
  profitFactor: number | null;
  avgTradePct: number | null;
  /** Average P&L per trade in quote currency. */
  expectancy: number | null;
  avgBarsInTrade: number | null;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  largestWin: number;
  largestLoss: number;
  /** Commission of these closed trades. */
  fees: number;
  /** Funding these closed trades paid (negative when received). */
  funding: number;
}

export type SideKey = "all" | "long" | "short";

/** Statistics of closed trades only; open positions are reported separately. */
export function computeTradeStats(trades: readonly Trade[]): TradeStats {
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
  let pctSum = 0;
  let fees = 0;
  let funding = 0;
  for (const t of [...trades].sort((a, b) => a.exitTime - b.exitTime)) {
    bars += t.bars;
    pctSum += t.pnlPct;
    fees += t.fees;
    funding += t.funding ?? 0;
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
  return {
    trades: count,
    wins,
    losses: count - wins,
    winRate: count ? (wins / count) * 100 : null,
    grossProfit,
    grossLoss,
    netProfit: grossProfit - grossLoss,
    profitFactor: count === 0 ? null : grossLoss === 0 ? (grossProfit > 0 ? Infinity : null) : grossProfit / grossLoss,
    avgTradePct: count ? pctSum / count : null,
    expectancy: count ? (grossProfit - grossLoss) / count : null,
    avgBarsInTrade: count ? bars / count : null,
    maxConsecutiveWins: maxW,
    maxConsecutiveLosses: maxL,
    largestWin,
    largestLoss,
    fees,
    funding,
  };
}

export interface Metrics {
  /** Change in equity over the run, open positions marked at the last close. */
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
  /** Closed trades (open positions are not counted here). */
  trades: number;
  wins: number;
  losses: number;
  /** Closed trades only; null without closed trades. */
  winRate: number | null;
  profitFactor: number | null;
  avgTradePct: number | null;
  /** Average P&L per closed trade in quote currency. */
  expectancy: number | null;
  avgBarsInTrade: number | null;
  /** Positions still open after the last bar. */
  openTrades: number;
  /** Their unrealized P&L at the last close (net of entry commission). */
  openPnl: number;
  /** Realized P&L of the closed trades. */
  closedPnl: number;
  /** Closed-trade statistics for all trades and per side; long + short add up to all. */
  sides: Record<SideKey, TradeStats>;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  largestWin: number;
  largestLoss: number;
  /** All commission paid, including the entry side of open positions. */
  fees: number;
  slippage: number;
  /** Net funding paid on perpetual positions (negative when received), open ones included. */
  funding: number;
  /** Positions closed by liquidation. */
  liquidations: number;
  /** Bars that touched both a stop and a target and were settled with finer candles. */
  intrabarBars: number;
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

  const all = computeTradeStats(trades);
  const sides: Record<SideKey, TradeStats> = {
    all,
    long: computeTradeStats(trades.filter((t) => t.side === "long")),
    short: computeTradeStats(trades.filter((t) => t.side === "short")),
  };
  const open = r.open ?? [];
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
    trades: all.trades,
    wins: all.wins,
    losses: all.losses,
    winRate: all.winRate,
    profitFactor: all.profitFactor,
    avgTradePct: all.avgTradePct,
    expectancy: all.expectancy,
    avgBarsInTrade: all.avgBarsInTrade,
    openTrades: open.length,
    openPnl: open.reduce((s, t) => s + t.pnl, 0),
    closedPnl: all.netProfit,
    sides,
    maxConsecutiveWins: all.maxConsecutiveWins,
    maxConsecutiveLosses: all.maxConsecutiveLosses,
    largestWin: all.largestWin,
    largestLoss: all.largestLoss,
    fees: r.fees,
    slippage: r.slippage,
    funding: r.funding ?? 0,
    liquidations: r.liquidations ?? 0,
    intrabarBars: r.intrabarBars ?? 0,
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

/** A plain number written as text ("-12.3400" from toFixed): spreadsheets read it as a number, not a formula. */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
/** A leading character that makes a spreadsheet read the cell as a formula (OWASP CSV injection). */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV cell. Text that could run as a formula gets a leading single quote (numbers, and
 * numbers already formatted as text, are left alone so a negative P&L stays a number).
 */
const csvCell = (v: string | number) => {
  let s = String(v);
  if (typeof v === "string" && FORMULA_START.test(s) && !PLAIN_NUMBER.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** One line of header text: every line break collapsed so a value cannot open a new line. */
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, " ");

const iso = (t: number) => new Date(t * 1000).toISOString();

export interface CsvOptions {
  /** Positions still open after the last bar, exported as rows with status "open". */
  open?: readonly OpenTrade[];
  /** Written first as "# label: value" lines (the run's Assumptions card). */
  assumptions?: readonly Assumption[];
}

export const CSV_COLUMNS = [
  "#",
  "symbol",
  "side",
  "status",
  "entry_time",
  "entry_price",
  "entry_reason",
  "exit_time",
  "exit_price",
  "exit_reason",
  "exit_detail",
  "qty",
  "pnl",
  "pnl_pct",
  "fees",
  "funding",
  "bars",
  "duration_sec",
  "mfe_pct",
  "mae_pct",
  "cum_pnl",
] as const;

/** Label of the exit column for a position still open at the end. */
export const OPEN_EXIT_LABEL = "Open (marked at last close)";

/**
 * Trades as CSV (ISO UTC times), one row per trade with every column, whatever
 * the table shows. With `assumptions`, the file starts with one
 * "# label: value" line per assumption. Open positions follow the closed
 * trades with status "open"; their exit columns hold the last-close mark.
 * `cum_pnl` is the running closed-trade P&L (blank for open positions).
 */
export function tradesToCsv(trades: readonly Trade[], opts: CsvOptions = {}): string {
  const head = opts.assumptions?.length
    ? ["# Strategy Lab trade log", ...opts.assumptions.map((a) => `# ${oneLine(a.label)}: ${oneLine(a.value)}`)]
    : [];
  const row = (cells: (string | number)[]) => cells.map(csvCell).join(",");
  let cum = 0;
  const closed = trades.map((t, i) =>
    row([
      i + 1,
      t.symbol,
      t.side,
      "closed",
      iso(t.entryTime),
      t.entryPrice,
      t.entryReason,
      iso(t.exitTime),
      t.exitPrice,
      EXIT_LABELS[t.exitReason],
      t.exitNote ?? "",
      t.qty,
      t.pnl.toFixed(4),
      t.pnlPct.toFixed(4),
      t.fees.toFixed(4),
      (t.funding ?? 0).toFixed(4),
      t.bars,
      Math.max(0, t.exitTime - t.entryTime),
      t.mfePct.toFixed(4),
      t.maePct.toFixed(4),
      (cum += t.pnl).toFixed(4),
    ]),
  );
  const open = (opts.open ?? []).map((t, i) =>
    row([
      trades.length + i + 1,
      t.symbol,
      t.side,
      "open",
      iso(t.entryTime),
      t.entryPrice,
      t.entryReason,
      iso(t.markTime),
      t.markPrice,
      OPEN_EXIT_LABEL,
      "",
      t.qty,
      t.pnl.toFixed(4),
      t.pnlPct.toFixed(4),
      t.fees.toFixed(4),
      (t.funding ?? 0).toFixed(4),
      t.bars,
      Math.max(0, t.markTime - t.entryTime),
      t.mfePct.toFixed(4),
      t.maePct.toFixed(4),
      "",
    ]),
  );
  return [...head, CSV_COLUMNS.join(","), ...closed, ...open].join("\n");
}
