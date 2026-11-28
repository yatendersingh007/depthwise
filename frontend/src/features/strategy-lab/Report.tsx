"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { assumptionsWarning, type Assumption } from "@/lib/strategy/assumptions";
import { EXIT_LABELS } from "@/lib/strategy/describe";
import type { OpenTrade, Trade } from "@/lib/strategy/engine";
import { METRIC_INFO, type MetricLabel } from "@/lib/strategy/metricInfo";
import { OPEN_EXIT_LABEL, monthlyReturns, tradesToCsv, type Metrics, type MonthlyRow, type SideKey, type TradeStats } from "@/lib/strategy/metrics";
import { formatMoney, formatPct, formatPrice, formatQty, formatSignedMoney, formatTime } from "@/lib/format";
import { Seg } from "./fields";
import {
  DEFAULT_HIDDEN,
  LOG_COLUMNS,
  buildLogRows,
  formatDuration,
  nextLogSort,
  scrollToRow,
  sortLogRows,
  virtualWindow,
  visibleColumns,
  type ColumnId,
  type LogRow,
  type LogSort,
} from "@/lib/strategy/tradelog";
import type { TradeSelection } from "./store";

export { EXIT_LABELS };

const tone = (n: number | null) => (n == null ? "" : n > 0 ? "up" : n < 0 ? "down" : "");
const ratio = (n: number | null) => (n == null || !Number.isFinite(n) ? "--" : n.toFixed(2));
const pct = (n: number | null, signed = true) => (n == null ? "--" : formatPct(n, signed));
const money = (n: number | null) => (n == null || !Number.isFinite(n) ? "--" : formatSignedMoney(n));

/** Profit factor: "--" without closed trades, "No losses" when nothing lost. */
export const profitFactorText = (pf: number | null) => (pf == null ? "--" : Number.isFinite(pf) ? pf.toFixed(2) : "No losses");

/** A signed amount with a text arrow, so gain and loss do not rely on color alone. */
export function SignedValue({ n, text }: { n: number | null; text: ReactNode }) {
  return (
    <>
      {n != null && n !== 0 && Number.isFinite(n) && (
        <span aria-hidden className="lab-arrow">
          {n > 0 ? "▴" : "▾"}
        </span>
      )}
      {text}
    </>
  );
}

/** Win rate with its count, e.g. "62.50%" and "5/8". */
const winRate = (s: Pick<TradeStats, "winRate" | "wins" | "trades">) =>
  s.winRate == null ? (
    "--"
  ) : (
    <>
      {formatPct(s.winRate, false)} <small>{`${s.wins}/${s.trades}`}</small>
    </>
  );

/** Small "i" in a circle, our own glyph in the shell's stroke style. */
function InfoGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.5h.01" />
    </svg>
  );
}

/** One-sentence explanation of a metric, on hover and keyboard focus (strategy-30). */
export function InfoTip({ label, text }: { label: string; text: string }) {
  const id = useId();
  return (
    <span className="lab-tip">
      <button type="button" className="lab-tip-btn" aria-label={`About ${label}`} aria-describedby={id}>
        <InfoGlyph />
      </button>
      <span role="tooltip" id={id} className="lab-tip-pop">
        {text}
      </span>
    </span>
  );
}

/** [label, value, tone class, signed number for the arrow]. Labels are typed so every tile has an info tip. */
type Tile = [label: MetricLabel, value: ReactNode, cls?: string, signed?: number | null];

function Tiles({ items }: { items: Tile[] }) {
  return (
    <dl className="stats lab-stats">
      {items.map(([label, value, cls, signed]) => (
        <div key={label} className="stat">
          <dt>
            <span>{label}</span>
            <InfoTip label={label} text={METRIC_INFO[label]} />
          </dt>
          <dd className={`num ${cls ?? ""}`}>{signed === undefined ? value : <SignedValue n={signed} text={value} />}</dd>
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
  m.openTrades ? m.openPnl : undefined,
];

/** Closed-trade tiles for one side (or all). */
function tradeTiles(s: TradeStats): Tile[] {
  return [
    ["Closed trades", s.trades.toLocaleString()],
    ["Win rate", winRate(s)],
    ["Profit factor", profitFactorText(s.profitFactor)],
    ["Closed P&L", money(s.netProfit), tone(s.netProfit), s.netProfit],
    ["Avg trade", pct(s.avgTradePct), tone(s.avgTradePct), s.avgTradePct],
    ["Expectancy", money(s.expectancy), tone(s.expectancy), s.expectancy],
    ["Avg bars in trade", s.avgBarsInTrade == null ? "--" : s.avgBarsInTrade.toFixed(1)],
    ["Largest win", s.trades ? money(s.largestWin) : "--", tone(s.largestWin), s.trades ? s.largestWin : undefined],
    ["Largest loss", s.trades ? money(s.largestLoss) : "--", tone(s.largestLoss), s.trades ? s.largestLoss : undefined],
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
  const funding = m.funding ?? 0;
  const liquidations = m.liquidations ?? 0;

  if (compact) {
    return (
      <Tiles
        items={[
          ["Net P&L", netPnl, tone(m.netProfit), m.netProfit],
          ["Max drawdown", drawdown, m.maxDrawdown > 0 ? "down" : ""],
          ["Win rate", winRate(m)],
          ["Profit factor", profitFactorText(m.profitFactor)],
          ["Fees paid", formatMoney(m.fees)],
          ["vs buy & hold", formatPct(vsHold), tone(vsHold), vsHold],
          ["Closed trades", m.trades.toLocaleString()],
          openTile(m),
        ]}
      />
    );
  }

  const s = m.sides[side];
  const costs: Tile[] = [
    ["Fees paid", formatMoney(m.fees)],
    ["Slippage", formatMoney(m.slippage)],
    ...(funding !== 0 ? ([["Funding", formatSignedMoney(funding)]] as Tile[]) : []),
    ["Total costs", formatMoney(m.fees + m.slippage + funding)],
  ];
  const groups: { title: string; items: Tile[] }[] =
    side === "all"
      ? [
          {
            title: "Return",
            items: [
              ["Net P&L", netPnl, tone(m.netProfit), m.netProfit],
              ["Buy & hold", formatPct(m.buyHoldPct), tone(m.buyHoldPct), m.buyHoldPct],
              ["vs buy & hold", formatPct(vsHold), tone(vsHold), vsHold],
              ["CAGR", pct(m.cagrPct), tone(m.cagrPct), m.cagrPct],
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
              ...(liquidations > 0 ? ([["Liquidations", liquidations.toLocaleString()]] as Tile[]) : []),
            ],
          },
          { title: "Trade quality", items: tradeTiles(s) },
          { title: "Costs", items: costs },
        ]
      : [
          { title: "Trade quality", items: tradeTiles(s) },
          {
            title: "Costs",
            items: [["Fees paid", formatMoney(s.fees)], ...(s.funding ? ([["Funding", formatSignedMoney(s.funding)]] as Tile[]) : [])],
          },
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
        {liquidations > 0 && (
          <span className="badge badge-warn" role="status">
            {liquidations} position{liquidations === 1 ? "" : "s"} liquidated
          </span>
        )}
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
export function AssumptionsCard({ items, note, title = "Assumptions" }: { items: readonly Assumption[]; note?: string; title?: string }) {
  const warning = assumptionsWarning(items);
  return (
    <details className="lab-details lab-assumptions" open={warning ? true : undefined}>
      <summary>
        {title}
        {warning && <span className="badge badge-warn">{warning}</span>}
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

/** Monthly returns from an equity curve, or precomputed rows (shared reports). */
export function MonthlyTable({ equity, capital, rows: given }: { equity?: { time: number; value: number }[]; capital: number; rows?: readonly MonthlyRow[] }) {
  const rows = useMemo(() => given ?? monthlyReturns(equity ?? [], capital), [given, equity, capital]);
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

export function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

type CellFn = (r: LogRow) => ReactNode;

const exitText = (r: LogRow) => (r.trade ? `${EXIT_LABELS[r.trade.exitReason]}${r.trade.exitNote ? ` · ${r.trade.exitNote}` : ""}` : OPEN_EXIT_LABEL);

/** One cell per column; open positions show their mark in the exit columns. `title` gives the full text of clipped cells. */
const CELLS: Record<ColumnId, { cls?: (r: LogRow) => string; render: CellFn; title?: (r: LogRow) => string }> = {
  symbol: { render: (r) => r.symbol },
  side: { cls: (r) => (r.side === "long" ? "up" : "down"), render: (r) => (r.side === "long" ? "Long" : "Short") },
  entryTime: { render: (r) => formatTime(r.entryTime) },
  entryPrice: { render: (r) => formatPrice(r.entryPrice) },
  entryReason: { cls: () => "lab-reason", render: (r) => r.entryReason, title: (r) => r.entryReason },
  exitTime: { render: (r) => (r.open ? <span className="badge badge-accent">Open</span> : formatTime(r.exitTime)) },
  exitPrice: { render: (r) => (r.open ? <span title={`Last close, ${formatTime(r.exitTime)}`}>{formatPrice(r.exitPrice)}</span> : formatPrice(r.exitPrice)) },
  exitReason: {
    cls: () => "lab-reason",
    title: exitText,
    render: (r) =>
      r.trade ? (
        <>
          {EXIT_LABELS[r.trade.exitReason]}
          {r.trade.exitNote && <small> · {r.trade.exitNote}</small>}
        </>
      ) : (
        OPEN_EXIT_LABEL
      ),
  },
  qty: { render: (r) => formatQty(r.qty) },
  bars: { render: (r) => r.bars },
  duration: { render: (r) => formatDuration(r.duration) },
  pnl: { cls: (r) => tone(r.pnl), render: (r) => <SignedValue n={r.pnl} text={formatSignedMoney(r.pnl)} /> },
  pnlPct: { cls: (r) => tone(r.pnl), render: (r) => <SignedValue n={r.pnlPct} text={formatPct(r.pnlPct)} /> },
  cumPnl: { cls: (r) => tone(r.cumPnl), render: (r) => (r.cumPnl == null ? "--" : <SignedValue n={r.cumPnl} text={formatSignedMoney(r.cumPnl)} />) },
  fees: { render: (r) => formatMoney(r.fees) },
  funding: { render: (r) => formatSignedMoney(r.funding) },
  mfe: { cls: (r) => tone(r.mfePct), render: (r) => formatPct(r.mfePct) },
  mae: { cls: (r) => tone(r.maePct), render: (r) => formatPct(r.maePct) },
};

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

/** Fixed row height of the virtual trade log, px (matches `.lab-vlist tbody tr` in lab.css). */
const ROW_H = 32;
const HEAD_H = 34;

/**
 * The trade log: newest first by default (open positions on top), sortable by any numeric, time or
 * text column, with a column chooser (duration, cumulative P&L, fees, funding and best/worst move
 * while held). Only the rows in view are rendered (strategy-29), so tens of thousands of trades
 * scroll smoothly with no cap. Each row's number is a toggle button that selects the trade,
 * highlights its chart markers and scrolls the price chart to it; Up/Down/Home/End move between
 * rows. A chart marker click selects and scrolls to its row.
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
  note,
  readOnly = false,
}: {
  trades: readonly Trade[];
  open?: readonly OpenTrade[];
  fileName: string;
  multi: boolean;
  assumptions?: readonly Assumption[];
  selected?: TradeSelection | null;
  onSelect?: (s: TradeSelection | null) => void;
  /** No row selection (shared reports). */
  readOnly?: boolean;
  /** Controlled hidden columns (saved in prefs); uncontrolled defaults when omitted. */
  hiddenColumns?: readonly ColumnId[];
  onHiddenColumnsChange?: (hidden: ColumnId[]) => void;
  /** Extra line under the tools, e.g. "latest 1,000 of 4,210 trades". */
  note?: string;
}) {
  const [sort, setSort] = useState<LogSort | null>(null);
  const [ownHidden, setOwnHidden] = useState<ColumnId[]>(() => [...DEFAULT_HIDDEN]);
  const hidden = hiddenColumns ?? ownHidden;
  const setHidden = onHiddenColumnsChange ?? setOwnHidden;
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 480 });
  const pendingFocus = useRef<string | null>(null);

  const rows = useMemo(() => sortLogRows(buildLogRows([...trades], [...open]), sort), [trades, open, sort]);
  const columns = visibleColumns(hidden, multi);
  const win = virtualWindow(view.top, view.height - HEAD_H, ROW_H, rows.length);

  // Track the viewport: scroll position and height.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight || 480 });
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [rows.length > 0]);

  /** Scrolls row `index` into view and focuses its button once it is rendered. */
  const reveal = (index: number, focus: boolean) => {
    const el = scroller.current;
    const row = rows[index];
    if (!el || !row) return;
    el.scrollTop = scrollToRow(index, el.scrollTop, el.clientHeight, ROW_H, HEAD_H);
    setView({ top: el.scrollTop, height: el.clientHeight || 480 });
    if (focus) pendingFocus.current = row.key;
  };

  // A selection made on the chart or the equity curve: bring its row into view.
  const selIndex = selected ? rows.findIndex((r) => r.key === selected.key) : -1;
  useEffect(() => {
    if (!selected || selected.from === "table" || selIndex < 0) return;
    reveal(selIndex, selected.from === "chart");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, selIndex]);

  // Focus a row button after the window re-renders around it.
  useEffect(() => {
    const key = pendingFocus.current;
    if (!key) return;
    const btn = scroller.current?.querySelector<HTMLButtonElement>(`button[data-key="${CSS.escape(key)}"]`);
    if (btn) {
      pendingFocus.current = null;
      btn.focus({ preventScroll: true });
    }
  });

  const onKeyDown = (e: KeyboardEvent<HTMLTableSectionElement>) => {
    const key = (e.target as HTMLElement).dataset?.key;
    if (!key) return;
    const i = rows.findIndex((r) => r.key === key);
    const next = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : null;
    if (next == null || next < 0 || next >= rows.length) return;
    e.preventDefault();
    reveal(next, true);
  };

  if (rows.length === 0) return <EmptyRun />;
  const sortCol = sort ? LOG_COLUMNS.find((c) => c.id === sort.col) : undefined;
  const order = sortCol && sort ? `sorted by ${sortCol.title.toLowerCase()}, ${sort.dir === "asc" ? "low to high" : "high to low"}` : "newest first";
  const ariaSort = (id: ColumnId) => (sort?.col === id ? (sort.dir === "asc" ? "ascending" : "descending") : undefined);
  const span = columns.length + 1;
  return (
    <div className="lab-trade-log">
      <div className="lab-table-tools">
        <span className="lab-hint" aria-live="polite">
          {trades.length.toLocaleString()} closed{open.length ? `, ${open.length} open` : ""} · {order}
          {readOnly ? "" : " · select a number to find the trade on the chart"}
          {note ? ` · ${note}` : ""}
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
      <div className="trades lab-vlist" ref={scroller} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight || 480 })}>
        <table aria-rowcount={rows.length + 1}>
          <caption className="sr-only">Trade log, {order}</caption>
          <thead>
            <tr aria-rowindex={1}>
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
          <tbody onKeyDown={onKeyDown}>
            {win.before > 0 && (
              <tr aria-hidden className="lab-spacer" style={{ height: win.before }}>
                <td colSpan={span} />
              </tr>
            )}
            {rows.slice(win.start, win.end).map((r, k) => {
              const sel = selected?.key === r.key;
              return (
                <tr key={r.key} aria-rowindex={win.start + k + 2} className={`${sel ? "lab-selected" : ""} ${r.open ? "lab-open-row" : ""}`}>
                  <td>
                    {!readOnly ? (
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
                    ) : (
                      <span className="lab-row-num num">{r.n}</span>
                    )}
                  </td>
                  {columns.map((c) => {
                    const cell = CELLS[c.id];
                    const cls = [c.numeric ? "num-col" : "", cell.cls?.(r) ?? ""].filter(Boolean).join(" ");
                    return (
                      <td key={c.id} className={cls || undefined} title={cell.title?.(r)}>
                        {cell.render(r)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {win.after > 0 && (
              <tr aria-hidden className="lab-spacer" style={{ height: win.after }}>
                <td colSpan={span} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
