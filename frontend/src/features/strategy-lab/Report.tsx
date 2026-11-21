"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ExitReason, Trade } from "@/lib/strategy/engine";
import { monthlyReturns, tradesToCsv, type Metrics } from "@/lib/strategy/metrics";
import { formatMoney, formatPct, formatPrice, formatQty, formatTime } from "@/lib/format";

const tone = (n: number | null) => (n == null ? "" : n > 0 ? "up" : n < 0 ? "down" : "");
const ratio = (n: number | null) => (n == null || !Number.isFinite(n) ? "—" : n.toFixed(2));

/** The headline metrics as stat tiles. `compact` shows the most important ones only. */
export function StatsGrid({ m, compact = false }: { m: Metrics; compact?: boolean }) {
  const items: [string, ReactNode, string?][] = [
    ["Net profit", <>{formatMoney(m.netProfit)} <small>{formatPct(m.netProfitPct)}</small></>, tone(m.netProfit)],
    ["Buy & hold", formatPct(m.buyHoldPct), tone(m.buyHoldPct)],
    ["CAGR", m.cagrPct == null ? "—" : formatPct(m.cagrPct), tone(m.cagrPct)],
    ["Max drawdown", <>{formatPct(-m.maxDrawdownPct)} <small>{formatMoney(m.maxDrawdown)}</small></>, m.maxDrawdown > 0 ? "down" : ""],
    ["Sharpe", ratio(m.sharpe), tone(m.sharpe)],
    ["Sortino", ratio(m.sortino), tone(m.sortino)],
    ["Calmar", ratio(m.calmar), tone(m.calmar)],
    ["Trades", m.trades.toLocaleString()],
    ["Win rate", formatPct(m.winRate, false)],
    ["Profit factor", Number.isFinite(m.profitFactor) ? m.profitFactor.toFixed(2) : m.trades ? "∞" : "—"],
    ["Exposure", formatPct(m.exposurePct, false)],
    ["Avg trade", formatPct(m.avgTradePct), tone(m.avgTradePct)],
    ["Expectancy", formatMoney(m.expectancy), tone(m.expectancy)],
    ["Avg bars in trade", m.avgBarsInTrade.toFixed(1)],
    ["Max consec. losses", String(m.maxConsecutiveLosses)],
    ["Max consec. wins", String(m.maxConsecutiveWins)],
    ["Largest win", formatMoney(m.largestWin), tone(m.largestWin)],
    ["Largest loss", formatMoney(m.largestLoss), tone(m.largestLoss)],
    ["Commission", formatMoney(m.fees)],
    ["Slippage", formatMoney(m.slippage)],
  ];
  return (
    <dl className="stats lab-stats">
      {(compact ? items.slice(0, 8) : items).map(([label, value, cls]) => (
        <div key={label} className="stat">
          <dt>{label}</dt>
          <dd className={`num ${cls ?? ""}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Background tint scaled by size of the move, from the up/down tokens. */
export const heat = (v: number, scale: number) => {
  const pct = Math.round(Math.min(1, Math.abs(v) / (scale || 1)) * 38);
  return { background: `color-mix(in srgb, var(${v >= 0 ? "--up" : "--down"}) ${pct}%, transparent)` };
};

export function MonthlyTable({ equity, capital }: { equity: { time: number; value: number }[]; capital: number }) {
  const rows = useMemo(() => monthlyReturns(equity, capital), [equity, capital]);
  if (rows.length === 0) return <div className="empty-state">No equity history to group by month.</div>;
  const scale = Math.max(1, ...rows.flatMap((r) => r.months.map((m) => Math.abs(m ?? 0))));
  return (
    <div className="trades lab-monthly">
      <table>
        <caption className="sr-only">Monthly returns (UTC), percent</caption>
        <thead>
          <tr>
            <th scope="col">Year</th>
            {MONTHS.map((m) => (
              <th key={m} scope="col" className="num-col">
                {m}
              </th>
            ))}
            <th scope="col" className="num-col">
              Year
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.year}>
              <th scope="row">{r.year}</th>
              {r.months.map((m, i) => (
                <td key={i} className={`num-col ${tone(m)}`} style={m == null ? undefined : heat(m, scale)}>
                  {m == null ? "" : formatPct(m)}
                </td>
              ))}
              <td className={`num-col lab-total ${tone(r.total)}`}>{formatPct(r.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const PAGE = 200;
export const EXIT_LABELS: Record<ExitReason, string> = { signal: "Signal", stop: "Stop loss", take: "Take profit", trail: "Trailing stop", end: "End of test" };

export function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function TradesTable({ trades, fileName, multi }: { trades: Trade[]; fileName: string; multi: boolean }) {
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [trades]);
  if (trades.length === 0) return <div className="empty-state">No trades. Try a longer history, looser conditions or another timeframe.</div>;
  const first = Math.max(0, trades.length - shown);
  return (
    <div className="trades">
      <div className="lab-table-tools">
        <span className="lab-hint">{trades.length.toLocaleString()} trades, newest first</span>
        <button type="button" className="btn small" onClick={() => downloadCsv(fileName, tradesToCsv(trades))}>
          Export CSV
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th>#</th>
            {multi && <th>Symbol</th>}
            <th>Side</th>
            <th>Entry</th>
            <th className="num-col">Entry price</th>
            <th>Exit</th>
            <th className="num-col">Exit price</th>
            <th>Reason</th>
            <th className="num-col">Qty</th>
            <th className="num-col">Bars</th>
            <th className="num-col">P&amp;L</th>
            <th className="num-col">P&amp;L %</th>
          </tr>
        </thead>
        <tbody>
          {trades
            .slice(first)
            .map((t, i) => ({ t, n: first + i + 1 }))
            .reverse()
            .map(({ t, n }) => (
              <tr key={n}>
                <td>{n}</td>
                {multi && <td>{t.symbol}</td>}
                <td className={t.side === "long" ? "up" : "down"}>{t.side === "long" ? "Long" : "Short"}</td>
                <td>{formatTime(t.entryTime)}</td>
                <td className="num-col">{formatPrice(t.entryPrice)}</td>
                <td>{formatTime(t.exitTime)}</td>
                <td className="num-col">{formatPrice(t.exitPrice)}</td>
                <td>{EXIT_LABELS[t.exitReason]}</td>
                <td className="num-col">{formatQty(t.qty)}</td>
                <td className="num-col">{t.bars}</td>
                <td className={`num-col ${tone(t.pnl)}`}>{formatMoney(t.pnl)}</td>
                <td className={`num-col ${tone(t.pnl)}`}>{formatPct(t.pnlPct)}</td>
              </tr>
            ))}
        </tbody>
      </table>
      {first > 0 && (
        <button type="button" className="btn more" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, first).toLocaleString()} older trades ({first.toLocaleString()} hidden)
        </button>
      )}
    </div>
  );
}
