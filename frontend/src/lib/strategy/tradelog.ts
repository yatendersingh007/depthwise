import type { OpenTrade, Trade } from "./engine";

/**
 * Trade log model (strategy-26): one row per closed trade and per position still open at the end,
 * with derived columns (duration, cumulative closed P&L, excursions), the column catalogue the
 * table and its column chooser use, and sorting. Pure, so the table and tests share it.
 */

export interface LogRow {
  /** Trade number: closed trades in the order they closed, then open positions. */
  n: number;
  key: string;
  open: boolean;
  symbol: string;
  side: Trade["side"];
  entryTime: number;
  entryPrice: number;
  entryReason: string;
  /** Exit time, or the last bar's time for an open position (where it is marked). */
  exitTime: number;
  /** Exit price, or the last close for an open position. */
  exitPrice: number;
  qty: number;
  bars: number;
  /** Seconds from entry to exit (or to the mark for an open position). */
  duration: number;
  pnl: number;
  pnlPct: number;
  fees: number;
  /** Funding paid while held (negative when received); 0 without funding. */
  funding: number;
  /** Best and worst price move while held, percent of the entry price (mfe >= 0 >= mae). */
  mfePct: number;
  maePct: number;
  /** Running total of closed-trade P&L up to and including this trade; null for open positions. */
  cumPnl: number | null;
  /** The source record, for type-specific cells (exit reason, mark time). */
  trade: Trade | null;
  openTrade: OpenTrade | null;
}

/** Stable id of a trade (closed or open) within one run. */
export const tradeKey = (t: { symbol: string; side: string; entryTime: number }) => `${t.symbol}:${t.side}:${t.entryTime}`;

/** Rows in their natural order: closed trades by close order, then open positions. */
export function buildLogRows(trades: readonly Trade[], open: readonly OpenTrade[] = []): LogRow[] {
  let cum = 0;
  const closed = trades.map((t, i): LogRow => {
    cum += t.pnl;
    return {
      n: i + 1,
      key: tradeKey(t),
      open: false,
      symbol: t.symbol,
      side: t.side,
      entryTime: t.entryTime,
      entryPrice: t.entryPrice,
      entryReason: t.entryReason,
      exitTime: t.exitTime,
      exitPrice: t.exitPrice,
      qty: t.qty,
      bars: t.bars,
      duration: Math.max(0, t.exitTime - t.entryTime),
      pnl: t.pnl,
      pnlPct: t.pnlPct,
      fees: t.fees,
      funding: t.funding ?? 0,
      mfePct: t.mfePct ?? 0,
      maePct: t.maePct ?? 0,
      cumPnl: cum,
      trade: t,
      openTrade: null,
    };
  });
  const live = open.map(
    (t, i): LogRow => ({
      n: trades.length + i + 1,
      key: tradeKey(t),
      open: true,
      symbol: t.symbol,
      side: t.side,
      entryTime: t.entryTime,
      entryPrice: t.entryPrice,
      entryReason: t.entryReason,
      exitTime: t.markTime,
      exitPrice: t.markPrice,
      qty: t.qty,
      bars: t.bars,
      duration: Math.max(0, t.markTime - t.entryTime),
      pnl: t.pnl,
      pnlPct: t.pnlPct,
      fees: t.fees,
      funding: t.funding ?? 0,
      mfePct: t.mfePct ?? 0,
      maePct: t.maePct ?? 0,
      cumPnl: null,
      trade: null,
      openTrade: t,
    }),
  );
  return [...closed, ...live];
}

export type ColumnId =
  | "symbol"
  | "side"
  | "entryTime"
  | "entryPrice"
  | "entryReason"
  | "exitTime"
  | "exitPrice"
  | "exitReason"
  | "qty"
  | "bars"
  | "duration"
  | "pnl"
  | "pnlPct"
  | "cumPnl"
  | "fees"
  | "funding"
  | "mfe"
  | "mae";

export interface LogColumn {
  id: ColumnId;
  label: string;
  /** Longer name for the column chooser and the sort button's accessible label. */
  title: string;
  numeric: boolean;
  /** Sort value; null sorts last in either direction. Columns without one are not sortable. */
  value?: (r: LogRow) => number | string | null;
  /** Shown before the user picks columns. */
  defaultOn: boolean;
}

export const LOG_COLUMNS: readonly LogColumn[] = [
  { id: "symbol", label: "Symbol", title: "Symbol", numeric: false, value: (r) => r.symbol, defaultOn: true },
  { id: "side", label: "Side", title: "Side (long or short)", numeric: false, value: (r) => r.side, defaultOn: true },
  { id: "entryTime", label: "Entry", title: "Entry time", numeric: false, value: (r) => r.entryTime, defaultOn: true },
  { id: "entryPrice", label: "Entry price", title: "Entry price", numeric: true, value: (r) => r.entryPrice, defaultOn: true },
  { id: "entryReason", label: "Opened by", title: "Why it opened", numeric: false, defaultOn: true },
  { id: "exitTime", label: "Exit", title: "Exit time", numeric: false, value: (r) => (r.open ? null : r.exitTime), defaultOn: true },
  { id: "exitPrice", label: "Exit price", title: "Exit price (last close if open)", numeric: true, value: (r) => r.exitPrice, defaultOn: true },
  { id: "exitReason", label: "Closed by", title: "Why it closed", numeric: false, defaultOn: true },
  { id: "qty", label: "Qty", title: "Quantity", numeric: true, value: (r) => r.qty, defaultOn: true },
  { id: "bars", label: "Bars", title: "Bars held", numeric: true, value: (r) => r.bars, defaultOn: false },
  { id: "duration", label: "Held", title: "Time held", numeric: true, value: (r) => r.duration, defaultOn: true },
  { id: "pnl", label: "P&L", title: "Profit or loss (unrealized if open)", numeric: true, value: (r) => r.pnl, defaultOn: true },
  { id: "pnlPct", label: "P&L %", title: "Profit or loss, percent of entry value", numeric: true, value: (r) => r.pnlPct, defaultOn: true },
  { id: "cumPnl", label: "Cum. P&L", title: "Cumulative closed P&L", numeric: true, value: (r) => r.cumPnl, defaultOn: true },
  { id: "fees", label: "Fees", title: "Commission paid", numeric: true, value: (r) => r.fees, defaultOn: false },
  { id: "funding", label: "Funding", title: "Funding paid while held (perpetuals; negative = received)", numeric: true, value: (r) => r.funding, defaultOn: false },
  { id: "mfe", label: "Best move", title: "Best move while held (max favorable excursion), percent", numeric: true, value: (r) => r.mfePct, defaultOn: false },
  { id: "mae", label: "Worst move", title: "Worst move while held (max adverse excursion), percent", numeric: true, value: (r) => r.maePct, defaultOn: false },
];

export const COLUMN_IDS: readonly ColumnId[] = LOG_COLUMNS.map((c) => c.id);
export const DEFAULT_HIDDEN: readonly ColumnId[] = LOG_COLUMNS.filter((c) => !c.defaultOn).map((c) => c.id);

/** Keeps only known column ids (saved prefs may come from another build). */
export const sanitizeHidden = (v: unknown): ColumnId[] =>
  Array.isArray(v) ? [...new Set(v.filter((id): id is ColumnId => typeof id === "string" && (COLUMN_IDS as readonly string[]).includes(id)))] : [...DEFAULT_HIDDEN];

/** Columns to show, in catalogue order; the symbol column only for multi-symbol runs. */
export const visibleColumns = (hidden: readonly ColumnId[], multi: boolean): LogColumn[] =>
  LOG_COLUMNS.filter((c) => !hidden.includes(c.id) && (multi || c.id !== "symbol"));

export interface LogSort {
  col: ColumnId;
  dir: "asc" | "desc";
}

/**
 * Next sort after pressing a column header: numbers and times start high-to-low, text A-Z; a third
 * press returns to the default order (null).
 */
export function nextLogSort(cur: LogSort | null, col: ColumnId): LogSort | null {
  const def = LOG_COLUMNS.find((c) => c.id === col);
  if (!def?.value) return cur;
  const first: LogSort["dir"] = def.numeric || col === "entryTime" || col === "exitTime" ? "desc" : "asc";
  if (!cur || cur.col !== col) return { col, dir: first };
  if (cur.dir === first) return { col, dir: first === "desc" ? "asc" : "desc" };
  return null;
}

/** Default order is newest first: open positions, then closed trades latest-closed first. */
export function sortLogRows(rows: readonly LogRow[], sort: LogSort | null): LogRow[] {
  const def = sort ? LOG_COLUMNS.find((c) => c.id === sort.col) : undefined;
  if (!sort || !def?.value) return [...rows].sort((a, b) => b.n - a.n);
  const get = def.value;
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = get(a);
    const vb = get(b);
    if (va == null || vb == null) return va == null && vb == null ? b.n - a.n : va == null ? 1 : -1;
    const d = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
    return d !== 0 ? sign * d : b.n - a.n;
  });
}

/** "45m", "5h 12m", "3d 4h". */
export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0m";
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

export interface VirtualWindow {
  /** First and one-past-last row index to render. */
  start: number;
  end: number;
  /** Spacer heights above and below the rendered rows, px. */
  before: number;
  after: number;
}

/**
 * Rows to render for a fixed-height virtual list (strategy-29): those inside the viewport plus
 * `overscan` on each side, with spacer heights that keep the scrollbar true to the full list.
 */
export function virtualWindow(scrollTop: number, viewport: number, rowHeight: number, count: number, overscan = 8): VirtualWindow {
  if (count <= 0 || !(rowHeight > 0)) return { start: 0, end: 0, before: 0, after: 0 };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(viewport, rowHeight) / rowHeight) + 1;
  const start = Math.min(count, Math.max(0, first - overscan));
  const end = Math.min(count, first + visible + overscan);
  return { start, end, before: start * rowHeight, after: (count - end) * rowHeight };
}

/** Scroll offset that brings row `index` into a viewport (unchanged when it is already fully visible). */
export function scrollToRow(index: number, scrollTop: number, viewport: number, rowHeight: number, header = 0): number {
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  const visibleTop = scrollTop;
  const visibleBottom = scrollTop + viewport - header;
  if (top < visibleTop) return top;
  if (bottom > visibleBottom) return Math.max(0, bottom - (viewport - header));
  return scrollTop;
}

/**
 * The trade to describe at an equity-curve time (strategy-28): one open at that time (the latest
 * entry wins), else the last one closed at or before it, else null.
 */
export function rowAtTime(rows: readonly LogRow[], time: number): LogRow | null {
  let held: LogRow | null = null;
  let closed: LogRow | null = null;
  for (const r of rows) {
    if (r.entryTime <= time && (r.open || time <= r.exitTime)) {
      if (!held || r.entryTime > held.entryTime) held = r;
    } else if (!r.open && r.exitTime <= time && (!closed || r.exitTime > closed.exitTime || (r.exitTime === closed.exitTime && r.n > closed.n))) closed = r;
  }
  return held ?? closed;
}
