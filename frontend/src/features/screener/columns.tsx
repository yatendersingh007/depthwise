import type { ReactNode } from "react";
import { Icon } from "@/components/shell/Icon";
import { compact, formatPrice } from "@/lib/format";
import { COLUMN_IDS, fieldLabel, type ColumnId, type SortKey } from "./screens";
import { Sparkline } from "./Sparkline";
import type { ScreenerRow, Trend } from "./types";
import styles from "./screener.module.css";

export interface Column {
  id: ColumnId;
  /** Short header text. */
  label: string;
  /** Longer explanation, shown as the header tooltip and in the column chooser. */
  title: string;
  sort?: SortKey;
  numeric?: boolean;
  /** Hidden unless some row has data for it (derivatives). */
  optional?: (row: ScreenerRow) => boolean;
  render(row: ScreenerRow): ReactNode;
}

const dash = <span className="muted">--</span>;

/** A signed percentage with a direction arrow, so up/down never rests on colour alone. */
export function signed(v: number | null | undefined, digits = 2) {
  if (v == null || !Number.isFinite(v)) return dash;
  const dir = v > 0 ? "up" : v < 0 ? "down" : undefined;
  return (
    <span className={`${styles.signed} ${dir ?? ""}`}>
      {dir && <Icon name={dir === "up" ? "arrowUp" : "arrowDown"} size={10} />}
      {`${v > 0 ? "+" : ""}${v.toFixed(digits)}%`}
    </span>
  );
}

function rsiCell(v: number | null | undefined) {
  if (v == null) return dash;
  const zone = v >= 70 ? "badge badge-warn" : v <= 30 ? `badge ${styles.badgeInfo}` : undefined;
  const label = v >= 70 ? "overbought" : v <= 30 ? "oversold" : undefined;
  return (
    <span className={zone} title={label}>
      {v.toFixed(1)}
    </span>
  );
}

const TREND_ICON = { up: "arrowUp", down: "arrowDown", flat: "flat" } as const;
const TREND_TEXT: Record<Trend, string> = { up: "Up", down: "Down", flat: "Flat" };

function trendCell(t: Trend | null | undefined) {
  if (!t) return dash;
  return (
    <span className={`${styles.trend} ${t === "up" ? "up" : t === "down" ? "down" : "muted"}`}>
      <Icon name={TREND_ICON[t]} size={10} />
      {TREND_TEXT[t]}
    </span>
  );
}

const rsiColumn = (id: "rsi15m" | "rsi1h" | "rsi4h" | "rsi1d", tf: string, title: string): Column => ({
  id,
  label: `RSI ${tf}`,
  title,
  sort: id,
  numeric: true,
  render: (r) => rsiCell(r[id]),
});

const trendColumn = (id: "trend15m" | "trend1h" | "trend4h" | "trend1d", tf: string, title: string): Column => ({
  id,
  label: `Trend ${tf}`,
  title,
  render: (r) => trendCell(r[id]),
});

const LIST: readonly Column[] = [
  { id: "spark", label: "24h", title: "Last 24 hourly closes", render: (r) => <Sparkline values={r.spark} /> },
  { id: "price", label: "Price", title: "Last price (USDT)", sort: "price", numeric: true, render: (r) => formatPrice(r.price) },
  { id: "changePct", label: "24h %", title: "Price change over 24 hours", sort: "changePct", numeric: true, render: (r) => signed(r.changePct) },
  { id: "quoteVolume", label: "Volume", title: "24h traded volume in USDT", sort: "quoteVolume", numeric: true, render: (r) => compact(r.quoteVolume) },
  {
    id: "volatility",
    label: "Volat.",
    title: "24h realized volatility (standard deviation of hourly log returns × √24)",
    sort: "volatility",
    numeric: true,
    render: (r) => (r.volatility == null ? dash : `${r.volatility.toFixed(2)}%`),
  },
  rsiColumn("rsi15m", "15m", "RSI(14) on 15m candles (loaded while in use)"),
  rsiColumn("rsi1h", "1h", "RSI(14) on 1h candles (live price as the forming bar)"),
  rsiColumn("rsi4h", "4h", "RSI(14) on 4h candles"),
  rsiColumn("rsi1d", "1D", "RSI(14) on daily candles (loaded while in use)"),
  trendColumn("trend15m", "15m", "EMA trend on 15m (EMA20 / EMA50; loaded while in use)"),
  trendColumn("trend1h", "1h", "EMA trend on 1h: up = price > EMA20 > EMA50, down = price < EMA20 < EMA50"),
  trendColumn("trend4h", "4h", "EMA trend on 4h (EMA20 / EMA50)"),
  trendColumn("trend1d", "1D", "EMA trend on daily candles (EMA20 / EMA50; loaded while in use)"),
  { id: "fromHighPct", label: "From high", title: "Distance from the 24h high", sort: "fromHighPct", numeric: true, render: (r) => signed(r.fromHighPct) },
  { id: "fromLowPct", label: "From low", title: "Distance from the 24h low", sort: "fromLowPct", numeric: true, render: (r) => signed(r.fromLowPct) },
  {
    id: "volSpike",
    label: "Vol spike",
    title: "Last closed 1h volume ÷ average of the 20 hours before it",
    sort: "volSpike",
    numeric: true,
    render: (r) => (r.volSpike == null ? dash : <span className={r.volSpike >= 2 ? "badge badge-accent" : undefined}>{r.volSpike.toFixed(2)}×</span>),
  },
  {
    id: "fundingRate",
    label: "Funding",
    title: "Perpetual funding rate",
    sort: "fundingRate",
    numeric: true,
    optional: (r) => r.fundingRate != null,
    render: (r) => signed(r.fundingRate, 4),
  },
  {
    id: "openInterestUsd",
    label: "OI",
    title: "Perpetual open interest (USD)",
    sort: "openInterestUsd",
    numeric: true,
    optional: (r) => r.openInterestUsd != null,
    render: (r) => (r.openInterestUsd == null ? dash : compact(r.openInterestUsd)),
  },
];

export const COLUMNS: Readonly<Record<ColumnId, Column>> = Object.fromEntries(LIST.map((c) => [c.id, c])) as Record<ColumnId, Column>;

/** Full name for the chooser ("RSI 15m", "24h sparkline"). */
export const columnName = (id: ColumnId) => (id === "spark" ? "24h sparkline" : fieldLabel(id));

/** The columns to draw, in order: optional ones (funding, open interest) only once some row has data. */
export function visibleColumns(ids: readonly ColumnId[], allRows: readonly ScreenerRow[]): Column[] {
  return ids.map((id) => COLUMNS[id]).filter((c) => c && (!c.optional || allRows.some(c.optional)));
}

/** Columns that exist but have no data source yet (shown disabled in the chooser). */
export const unavailableColumns = (allRows: readonly ScreenerRow[]) => new Set(COLUMN_IDS.filter((id) => COLUMNS[id].optional && !allRows.some(COLUMNS[id].optional!)));
