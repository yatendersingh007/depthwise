"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Assumption } from "@/lib/strategy/assumptions";
import { EXIT_LABELS } from "@/lib/strategy/describe";
import type { OpenTrade, Trade } from "@/lib/strategy/engine";
import { OPEN_EXIT_LABEL, monthlyReturns, tradesToCsv, type Metrics, type SideKey, type TradeStats } from "@/lib/strategy/metrics";
import { formatMoney, formatPct, formatPrice, formatQty, formatSignedMoney, formatTime } from "@/lib/format";
import { Seg } from "./fields";
import { tradeKey, type TradeSelection } from "./store";

export { EXIT_LABELS };

const tone = (n: number | null) => (n == null ? "" : n > 0 ? "up" : n < 0 ? "down" : "");
const ratio = (n: number | null) => (n == null || !Number.isFinite(n) ? "—" : n.toFixed(2));
const pct = (n: number | null, signed = true) => (n == null ? "—" : formatPct(n, signed));
const money = (n: number | null) => (n == null || !Number.isFinite(n) ? "—" : formatSignedMoney(n));

/** Profit factor: "—" without closed trades, "No losses" when nothing lost. */
export const profitFactorText = (pf: number | null) => (pf == null ? "—" : Number.isFinite(pf) ? pf.toFixed(2) : "No losses");

/** Win rate with its count, e.g. "62.50%" and "5/8". */
const winRate = (s: Pick<TradeStats, "winRate" | "wins" | "trades">) =>
  s.winRate == null ? (
    "—"
  ) : (
    <>
      {formatPct(s.winRate, false)} <small>{`${s.wins}/${s.trades}`}</small>
    </>
  );

type Tile = [label: string, value: ReactNode, cls?: string];

function Tiles({ items }: { items: Tile[] }) {
  return (
    <dl className="stats lab-stats">
      {items.map(([label, value, cls]) => (
        <div key={label} className="stat">
          <dt>{label}</dt>
          <dd className={`num ${cls ?? ""}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const openTile = (m: Metrics): Tile => [
  "Unrealized P&L",
  m.openTrades ? (
    <>
      {money(m.openPnl)} <small>{m.openTrades} open</small>
    </>
  ) : (
    "None open"
  ),
  m.openTrades ? tone(m.openPnl) : "",
];

/** Closed-trade tiles for one side (or all). */
function tradeTiles(s: TradeStats): Tile[] {
  return [
    ["Closed trades", s.trades.toLocaleString()],
    ["Win rate", winRate(s)],
    ["Profit factor", profitFactorText(s.profitFactor)],
    ["Closed P&L", money(s.netProfit), tone(s.netProfit)],
    ["Avg trade", pct(s.avgTradePct), tone(s.avgTradePct)],
    ["Expectancy", money(s.expectancy), tone(s.expectancy)],
    ["Avg bars in trade", s.avgBarsInTrade == null ? "—" : s.avgBarsInTrade.toFixed(1)],
    ["Largest win", s.trades ? money(s.largestWin) : "—", tone(s.largestWin)],
    ["Largest loss", s.trades ? money(s.largestLoss) : "—", tone(s.largestLoss)],
    ["Max consec. wins", String(s.maxConsecutiveWins)],
    ["Max consec. losses", String(s.maxConsecutiveLosses)],
  ];
}

/**
 * The scorecard. `compact` shows the headline set (net P&L, drawdown, win rate n/N, profit factor,
 * fees, vs buy & hold, trades, open P&L). The full view groups metrics into Return / Risk /
 * Trade quality / Costs and can split trade quality by side; long + short always add up to all.
 */
export function StatsGrid({ m, compact = false }: { m: Metrics; compact?: boolean }) {
  const [side, setSide] = useState<SideKey>("all");
  const netPnl = (
    <>
      {money(m.netProfit)} <small>{formatPct(m.netProfitPct)}</small>
    </>
  );
  const drawdown = (
    <>
      {formatPct(-m.maxDrawdownPct)} <small>{formatMoney(m.maxDrawdown)}</small>
    </>
  );
  const vsHold = m.netProfitPct - m.buyHoldPct;

  if (compact) {
    return (
      <Tiles
        items={[
          ["Net P&L", netPnl, tone(m.netProfit)],
          ["Max drawdown", drawdown, m.maxDrawdown > 0 ? "down" : ""],
          ["Win rate", winRate(m)],
          ["Profit factor", profitFactorText(m.profitFactor)],
          ["Fees paid", formatMoney(m.fees)],
          ["vs buy & hold", formatPct(vsHold), tone(vsHold)],
          ["Closed trades", m.trades.toLocaleString()],
          openTile(m),
        ]}
      />
    );
  }

  const s = m.sides[side];
  const groups: { title: string; items: Tile[] }[] =
    side === "all"
      ? [
          {
            title: "Return",
            items: [
              ["Net P&L", netPnl, tone(m.netProfit)],
              ["Buy & hold", formatPct(m.buyHoldPct), tone(m.buyHoldPct)],
              ["vs buy & hold", formatPct(vsHold), tone(vsHold)],
              ["CAGR", pct(m.cagrPct), tone(m.cagrPct)],
              openTile(m),
            ],
          },
          {
            title: "Risk",
            items: [
              ["Max drawdown", drawdown, m.maxDrawdown > 0 ? "down" : ""],
              ["Sharpe", ratio(m.sharpe), tone(m.sharpe)],
              ["Sortino", ratio(m.sortino), tone(m.sortino)],
              ["Calmar", ratio(m.calmar), tone(m.calmar)],
              ["Exposure", formatPct(m.exposurePct, false)],
            ],
          },
          { title: "Trade quality", items: tradeTiles(s) },
          {
            title: "Costs",
            items: [
              ["Fees paid", formatMoney(m.fees)],
              ["Slippage", formatMoney(m.slippage)],
              ["Total costs", formatMoney(m.fees + m.slippage)],
            ],
          },
        ]
      : [
          { title: "Trade quality", items: tradeTiles(s) },
          { title: "Costs", items: [["Fees paid", formatMoney(s.fees)]] },
        ];

  return (
    <div className="lab-scorecard">
      <div className="lab-scorecard-head">
        <Seg
          label="Trades to include"
          value={side}
          options={[
            { value: "all", label: `All ${m.sides.all.trades}` },
            { value: "long", label: `Long ${m.sides.long.trades}` },
            { value: "short", label: `Short ${m.sides.short.trades}` },
          ]}
          onChange={setSide}
        />
        <span className="lab-hint">
          {side === "all"
            ? "Closed trades only; open positions are counted under Unrealized P&L."
            : `${side === "long" ? "Long" : "Short"} closed trades only. Return and risk cover the whole account, so they show under All.`}
        </span>
      </div>
      {groups.map((g) => (
        <section key={g.title} className="lab-stat-group" aria-label={g.title}>
          <h3>{g.title}</h3>
          <Tiles items={g.items} />
        </section>
      ))}
    </div>
  );
}

/** Shown instead of the scorecard and chart when a run has no trades at all. */
export function EmptyRun() {
  return (
    <div className="empty-state lab-empty" role="status">
      <strong>No trades in this range</strong>
      <p className="lab-hint">The entry rules never fired on the tested bars. Try a longer history, looser conditions, another timeframe or a different market.</p>
    </div>
  );
}

/** Every setting that shaped the result, in plain language; also written at the top of the CSV. */
export function AssumptionsCard({ items, note }: { items: readonly Assumption[]; note?: string }) {
  const warn = items.some((a) => a.warn);
  return (
    <details className="lab-details lab-assumptions" open={warn || undefined}>
      <summary>
        Assumptions
        {warn && <span className="badge badge-warn">Less history than requested</span>}
      </summary>
      <dl>
        {items.map((a) => (
          <div key={a.key} className={a.warn ? "warn" : ""}>
            <dt>{a.label}</dt>
            <dd>{a.value}</dd>
          </div>
        ))}
      </dl>
      <p className="lab-hint">{note ?? "Simulated on past candles. Past results don't predict future returns."}</p>
    </details>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Background tint scaled by size of the move, from the up/down tokens. */
export const heat = (v: number, scale: number) => {
  const p = Math.round(Math.min(1, Math.abs(v) / (scale || 1)) * 38);
  return { background: `color-mix(in srgb, var(${v >= 0 ? "--up" : "--down"}) ${p}%, transparent)` };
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

export function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

type Row = { n: number; key: string; open: false; t: Trade } | { n: number; key: string; open: true; t: OpenTrade };

/**
 * The trade log, newest first, with open positions on top. Each row's number is a toggle button
 * (keyboard reachable) that selects the trade and highlights its chart markers; a chart marker
 * click selects and scrolls to its row.
 */
export function TradesTable({
  trades,
  open = [],
  fileName,
  multi,
  assumptions,
  selected,
  onSelect,
}: {
  trades: Trade[];
  open?: OpenTrade[];
  fileName: string;
  multi: boolean;
  assumptions?: readonly Assumption[];
  selected?: TradeSelection | null;
  onSelect?: (s: TradeSelection | null) => void;
}) {
  const [shown, setShown] = useState(PAGE);
  const body = useRef<HTMLTableSectionElement>(null);
  useEffect(() => setShown(PAGE), [trades]);

  const rows = useMemo<Row[]>(() => {
    const closed: Row[] = trades.map((t, i) => ({ n: i + 1, key: tradeKey(t), open: false, t }));
    const live: Row[] = open.map((t, i) => ({ n: trades.length + i + 1, key: tradeKey(t), open: true, t }));
    return [...live.reverse(), ...closed.reverse()];
  }, [trades, open]);

  // A selection made on the chart: reveal its row (loading older pages if needed) and bring it into view.
  const selIndex = selected ? rows.findIndex((r) => r.key === selected.key) : -1;
  useEffect(() => {
    if (!selected || selected.from !== "chart" || selIndex < 0) return;
    if (selIndex >= shown) {
      setShown(Math.ceil((selIndex + 1) / PAGE) * PAGE);
      return;
    }
    const btn = body.current?.querySelector<HTMLButtonElement>(`button[data-key="${CSS.escape(selected.key)}"]`);
    btn?.scrollIntoView({ block: "nearest" });
    btn?.focus({ preventScroll: true });
  }, [selected, selIndex, shown]);

  if (rows.length === 0) return <EmptyRun />;
  const hidden = Math.max(0, rows.length - shown);
  return (
    <div className="trades">
      <div className="lab-table-tools">
        <span className="lab-hint">
          {trades.length.toLocaleString()} closed{open.length ? `, ${open.length} open` : ""} · newest first · select a number to find the trade on the chart
        </span>
        <button type="button" className="btn small" onClick={() => downloadCsv(fileName, tradesToCsv(trades, { open, assumptions }))}>
          Export CSV
        </button>
      </div>
      <table>
        <caption className="sr-only">Trade log, newest first</caption>
        <thead>
          <tr>
            <th scope="col">#</th>
            {multi && <th scope="col">Symbol</th>}
            <th scope="col">Side</th>
            <th scope="col">Entry</th>
            <th scope="col" className="num-col">
              Entry price
            </th>
            <th scope="col">Opened by</th>
            <th scope="col">Exit</th>
            <th scope="col" className="num-col">
              Exit price
            </th>
            <th scope="col">Closed by</th>
            <th scope="col" className="num-col">
              Qty
            </th>
            <th scope="col" className="num-col">
              Bars
            </th>
            <th scope="col" className="num-col">
              P&amp;L
            </th>
            <th scope="col" className="num-col">
              P&amp;L %
            </th>
          </tr>
        </thead>
        <tbody ref={body}>
          {rows.slice(0, shown).map((r) => {
            const t = r.t;
            const sel = selected?.key === r.key;
            return (
              <tr key={r.key} className={`${sel ? "lab-selected" : ""} ${r.open ? "lab-open-row" : ""}`}>
                <td>
                  <button
                    type="button"
                    className="lab-row-btn num"
                    data-key={r.key}
                    aria-pressed={sel}
                    aria-label={`Trade ${r.n}${r.open ? ", open" : ""}: ${t.side} ${formatTime(t.entryTime)}`}
                    onClick={() => onSelect?.(sel ? null : { key: r.key, from: "table" })}
                  >
                    {r.n}
                  </button>
                </td>
                {multi && <td>{t.symbol}</td>}
                <td className={t.side === "long" ? "up" : "down"}>{t.side === "long" ? "Long" : "Short"}</td>
                <td>{formatTime(t.entryTime)}</td>
                <td className="num-col">{formatPrice(t.entryPrice)}</td>
                <td className="lab-reason">{t.entryReason}</td>
                {r.open ? (
                  <>
                    <td>
                      <span className="badge badge-accent">Open</span>
                    </td>
                    <td className="num-col" title={`Last close, ${formatTime(r.t.markTime)}`}>
                      {formatPrice(r.t.markPrice)}
                    </td>
                    <td className="lab-reason">{OPEN_EXIT_LABEL}</td>
                  </>
                ) : (
                  <>
                    <td>{formatTime(r.t.exitTime)}</td>
                    <td className="num-col">{formatPrice(r.t.exitPrice)}</td>
                    <td className="lab-reason">
                      {EXIT_LABELS[r.t.exitReason]}
                      {r.t.exitNote && <small>{r.t.exitNote}</small>}
                    </td>
                  </>
                )}
                <td className="num-col">{formatQty(t.qty)}</td>
                <td className="num-col">{t.bars}</td>
                <td className={`num-col ${tone(t.pnl)}`}>{formatSignedMoney(t.pnl)}</td>
                <td className={`num-col ${tone(t.pnl)}`}>{formatPct(t.pnlPct)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {hidden > 0 && (
        <button type="button" className="btn more" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, hidden).toLocaleString()} older trades ({hidden.toLocaleString()} hidden)
        </button>
      )}
    </div>
  );
}
