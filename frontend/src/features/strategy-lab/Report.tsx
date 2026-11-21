"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Assumption } from "@/lib/strategy/assumptions";
import { EXIT_LABELS } from "@/lib/strategy/describe";
import type { OpenTrade, Trade } from "@/lib/strategy/engine";
import { OPEN_EXIT_LABEL, monthlyReturns, tradesToCsv, type Metrics, type SideKey, type TradeStats } from "@/lib/strategy/metrics";
import { formatMoney, formatPct, formatPrice, formatQty, formatSignedMoney, formatTime } from "@/lib/format";
import { Seg } from "./fields";
import {
  DEFAULT_HIDDEN,
  LOG_COLUMNS,
  buildLogRows,
  formatDuration,
  nextLogSort,
  sortLogRows,
  visibleColumns,
  type ColumnId,
  type LogRow,
  type LogSort,
} from "@/lib/strategy/tradelog";
import type { TradeSelection } from "./store";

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

type CellFn = (r: LogRow) => ReactNode;

/** One cell per column; open positions show their mark in the exit columns. */
const CELLS: Record<ColumnId, { cls?: (r: LogRow) => string; render: CellFn }> = {
  symbol: { render: (r) => r.symbol },
  side: { cls: (r) => (r.side === "long" ? "up" : "down"), render: (r) => (r.side === "long" ? "Long" : "Short") },
  entryTime: { render: (r) => formatTime(r.entryTime) },
  entryPrice: { render: (r) => formatPrice(r.entryPrice) },
  entryReason: { cls: () => "lab-reason", render: (r) => r.entryReason },
  exitTime: { render: (r) => (r.open ? <span className="badge badge-accent">Open</span> : formatTime(r.exitTime)) },
  exitPrice: { render: (r) => (r.open ? <span title={`Last close, ${formatTime(r.exitTime)}`}>{formatPrice(r.exitPrice)}</span> : formatPrice(r.exitPrice)) },
  exitReason: {
    cls: () => "lab-reason",
    render: (r) =>
      r.trade ? (
        <>
          {EXIT_LABELS[r.trade.exitReason]}
          {r.trade.exitNote && <small>{r.trade.exitNote}</small>}
        </>
      ) : (
        OPEN_EXIT_LABEL
      ),
  },
  qty: { render: (r) => formatQty(r.qty) },
  bars: { render: (r) => r.bars },
  duration: { render: (r) => formatDuration(r.duration) },
  pnl: { cls: (r) => tone(r.pnl), render: (r) => <SignedValue n={r.pnl} text={formatSignedMoney(r.pnl)} /> },
  pnlPct: { cls: (r) => tone(r.pnl), render: (r) => formatPct(r.pnlPct) },
  cumPnl: { cls: (r) => tone(r.cumPnl), render: (r) => (r.cumPnl == null ? "—" : formatSignedMoney(r.cumPnl)) },
  fees: { render: (r) => formatMoney(r.fees) },
  mfe: { cls: (r) => tone(r.mfePct), render: (r) => formatPct(r.mfePct) },
  mae: { cls: (r) => tone(r.maePct), render: (r) => formatPct(r.maePct) },
};

/** A signed amount with a text arrow, so gain and loss do not rely on color alone. */
function SignedValue({ n, text }: { n: number; text: string }) {
  return (
    <>
      {n !== 0 && (
        <span aria-hidden className="lab-arrow">
          {n > 0 ? "▴" : "▾"}
        </span>
      )}
      {text}
    </>
  );
}

/** Disclosure with one checkbox per column. */
function ColumnChooser({ hidden, multi, onChange }: { hidden: readonly ColumnId[]; multi: boolean; onChange: (hidden: ColumnId[]) => void }) {
  const choices = LOG_COLUMNS.filter((c) => multi || c.id !== "symbol");
  const shown = choices.filter((c) => !hidden.includes(c.id)).length;
  return (
    <details className="lab-columns">
      <summary className="btn small">
        Columns <span className="count num">{`${shown}/${choices.length}`}</span>
      </summary>
      <fieldset className="glass lab-columns-pop">
        <legend className="sr-only">Trade log columns</legend>
        {choices.map((c) => {
          const on = !hidden.includes(c.id);
          return (
            <label key={c.id} className="check">
              <input
                type="checkbox"
                checked={on}
                // Keep at least one data column.
                disabled={on && shown <= 1}
                onChange={() => onChange(on ? [...hidden, c.id] : hidden.filter((id) => id !== c.id))}
              />
              {c.title}
            </label>
          );
        })}
        <button type="button" className="btn small" onClick={() => onChange([...DEFAULT_HIDDEN])}>
          Reset columns
        </button>
      </fieldset>
    </details>
  );
}

/**
 * The trade log: newest first by default (open positions on top), sortable by any numeric, time or
 * text column, with a column chooser (duration, cumulative P&L, fees and best/worst move while
 * held). Each row's number is a toggle button (keyboard reachable) that selects the trade,
 * highlights its chart markers and scrolls the price chart to it; a chart marker click selects and
 * scrolls to its row.
 */
export function TradesTable({
  trades,
  open = [],
  fileName,
  multi,
  assumptions,
  selected,
  onSelect,
  hiddenColumns,
  onHiddenColumnsChange,
}: {
  trades: Trade[];
  open?: OpenTrade[];
  fileName: string;
  multi: boolean;
  assumptions?: readonly Assumption[];
  selected?: TradeSelection | null;
  onSelect?: (s: TradeSelection | null) => void;
  /** Controlled hidden columns (saved in prefs); uncontrolled defaults when omitted. */
  hiddenColumns?: readonly ColumnId[];
  onHiddenColumnsChange?: (hidden: ColumnId[]) => void;
}) {
  const [shown, setShown] = useState(PAGE);
  const [sort, setSort] = useState<LogSort | null>(null);
  const [ownHidden, setOwnHidden] = useState<ColumnId[]>(() => [...DEFAULT_HIDDEN]);
  const hidden = hiddenColumns ?? ownHidden;
  const setHidden = onHiddenColumnsChange ?? setOwnHidden;
  const body = useRef<HTMLTableSectionElement>(null);
  useEffect(() => setShown(PAGE), [trades, sort]);

  const rows = useMemo(() => sortLogRows(buildLogRows(trades, open), sort), [trades, open, sort]);
  const columns = visibleColumns(hidden, multi);

  // A selection made on the chart: reveal its row (loading more pages if needed) and bring it into view.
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
  const remaining = Math.max(0, rows.length - shown);
  const sortCol = sort ? LOG_COLUMNS.find((c) => c.id === sort.col) : undefined;
  const order = sortCol && sort ? `sorted by ${sortCol.title.toLowerCase()}, ${sort.dir === "asc" ? "low to high" : "high to low"}` : "newest first";
  const ariaSort = (id: ColumnId) => (sort?.col === id ? (sort.dir === "asc" ? "ascending" : "descending") : undefined);
  return (
    <div className="trades">
      <div className="lab-table-tools">
        <span className="lab-hint" aria-live="polite">
          {trades.length.toLocaleString()} closed{open.length ? `, ${open.length} open` : ""} · {order} · select a number to find the trade on the chart
        </span>
        <span className="lab-table-actions">
          {sort && (
            <button type="button" className="btn small" onClick={() => setSort(null)}>
              Newest first
            </button>
          )}
          <ColumnChooser hidden={hidden} multi={multi} onChange={setHidden} />
          <button type="button" className="btn small" onClick={() => downloadCsv(fileName, tradesToCsv(trades, { open, assumptions }))}>
            Export CSV
          </button>
        </span>
      </div>
      <table>
        <caption className="sr-only">Trade log, {order}</caption>
        <thead>
          <tr>
            <th scope="col">#</th>
            {columns.map((c) => {
              const dir = sort?.col === c.id ? sort.dir : null;
              return (
                <th key={c.id} scope="col" className={c.numeric ? "num-col" : undefined} aria-sort={ariaSort(c.id)} title={c.title}>
                  {c.value ? (
                    <button type="button" className="lab-sort-btn" onClick={() => setSort((s) => nextLogSort(s, c.id))} aria-label={`Sort by ${c.title.toLowerCase()}`}>
                      {c.label}
                      <span aria-hidden className="lab-sort-mark">
                        {dir === "asc" ? "▲" : dir === "desc" ? "▼" : ""}
                      </span>
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody ref={body}>
          {rows.slice(0, shown).map((r) => {
            const sel = selected?.key === r.key;
            return (
              <tr key={r.key} className={`${sel ? "lab-selected" : ""} ${r.open ? "lab-open-row" : ""}`}>
                <td>
                  <button
                    type="button"
                    className="lab-row-btn num"
                    data-key={r.key}
                    aria-pressed={sel}
                    aria-label={`Trade ${r.n}${r.open ? ", open" : ""}: ${r.side} ${r.symbol} ${formatTime(r.entryTime)}`}
                    onClick={() => onSelect?.(sel ? null : { key: r.key, from: "table" })}
                  >
                    {r.n}
                  </button>
                </td>
                {columns.map((c) => {
                  const cell = CELLS[c.id];
                  const cls = [c.numeric ? "num-col" : "", cell.cls?.(r) ?? ""].filter(Boolean).join(" ");
                  return (
                    <td key={c.id} className={cls || undefined}>
                      {cell.render(r)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {remaining > 0 && (
        <button type="button" className="btn more" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, remaining).toLocaleString()} more trades ({remaining.toLocaleString()} hidden)
        </button>
      )}
    </div>
  );
}
