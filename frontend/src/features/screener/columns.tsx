import type { ReactNode } from "react";
import { compact, formatPrice } from "@/lib/format";
import type { SortKey } from "./screens";
import { Sparkline } from "./Sparkline";
import type { ScreenerRow, Trend } from "./types";
import styles from "./screener.module.css";

export interface Column {
  id: string;
  label: string;
  /** Longer explanation, shown as the header tooltip. */
  title: string;
  sort?: SortKey;
  numeric?: boolean;
  /** Hidden unless some row has data for it (derivatives). */
  optional?: (row: ScreenerRow) => boolean;
  render(row: ScreenerRow): ReactNode;
}

const dash = <span className="muted">—</span>;

const signed = (v: number | null | undefined, digits = 2) => {
  if (v == null || !Number.isFinite(v)) return dash;
  const cls = v > 0 ? "up" : v < 0 ? "down" : undefined;
  return <span className={cls}>{`${v > 0 ? "+" : ""}${v.toFixed(digits)}%`}</span>;
};

function rsiCell(v: number | null) {
  if (v == null) return dash;
  const zone = v >= 70 ? "badge badge-warn" : v <= 30 ? `badge ${styles.badgeInfo}` : undefined;
  const label = v >= 70 ? "overbought" : v <= 30 ? "oversold" : undefined;
  return (
    <span className={zone} title={label}>
      {v.toFixed(1)}
    </span>
  );
}

const TREND_TEXT: Record<Trend, string> = { up: "▲ Up", down: "▼ Down", flat: "◆ Flat" };

function trendCell(t: Trend | null) {
  if (!t) return dash;
  return <span className={`${styles.trend} ${t === "up" ? "up" : t === "down" ? "down" : "muted"}`}>{TREND_TEXT[t]}</span>;
}

export const COLUMNS: readonly Column[] = [
  {
    id: "spark",
    label: "24h",
    title: "Last 24 hourly closes",
    render: (r) => <Sparkline values={r.spark} />,
  },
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
  { id: "rsi1h", label: "RSI 1h", title: "RSI(14) on 1h candles (live price as the forming bar)", sort: "rsi1h", numeric: true, render: (r) => rsiCell(r.rsi1h) },
  { id: "rsi4h", label: "RSI 4h", title: "RSI(14) on 4h candles", sort: "rsi4h", numeric: true, render: (r) => rsiCell(r.rsi4h) },
  { id: "trend1h", label: "Trend 1h", title: "EMA trend on 1h: up = price > EMA20 > EMA50, down = price < EMA20 < EMA50", render: (r) => trendCell(r.trend1h) },
  { id: "trend4h", label: "Trend 4h", title: "EMA trend on 4h (EMA20 / EMA50)", render: (r) => trendCell(r.trend4h) },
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
