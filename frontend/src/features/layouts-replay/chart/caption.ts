/** Text of the footer under each captured chart (pure, unit tested). */
import { compact, formatPct, formatPrice } from "../../../lib/format";
import { intervalLabel, type Candle, type Interval } from "../../../lib/types";

/** The Lightweight Charts attribution every capture carries. */
export const LWC_CREDIT = "Charts by TradingView Lightweight Charts";
export const WORDMARK = "TradeView";

export interface Caption {
  /** Symbol and timeframe, after the wordmark. */
  title: string;
  /** OHLC, change and volume of the newest bar on screen, or "" when there are no bars. */
  legend: string;
  /** Capture time with its zone: "2026-11-22 14:05:09 UTC". */
  when: string;
  credit: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-11-22 14:05:09 UTC": the zone of the chart's time axis. */
export function captureTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
}

export function legendText(bar: Candle | undefined): string {
  if (!bar) return "";
  const change = bar.open ? ((bar.close - bar.open) / bar.open) * 100 : 0;
  return `O ${formatPrice(bar.open)}  H ${formatPrice(bar.high)}  L ${formatPrice(bar.low)}  C ${formatPrice(bar.close)}  ${formatPct(change)}  Vol ${compact(bar.volume)}`;
}

export function captionFor(symbol: string, interval: Interval, candles: readonly Candle[], nowMs: number): Caption {
  return { title: `${symbol} · ${intervalLabel(interval)}`, legend: legendText(candles.at(-1)), when: captureTime(nowMs), credit: LWC_CREDIT };
}

/** "BTCUSDT_1h_2026-11-22_14-05-09" (UTC, to the second), a capture's file name without the extension. */
export function captureFileName(prefix: string, nowMs: number): string {
  const t = captureTime(nowMs).replace(" UTC", "").replace(" ", "_").replace(/:/g, "-");
  const safe = prefix.replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  return `${safe || "TradeView"}_${t}`;
}

/** Prefix of a whole-layout capture: the layout's own name ("Swing 4h" → "Swing_4h_layout"). */
export const layoutCapturePrefix = (name: string | null | undefined) => `${name?.trim() || "TradeView"}_layout`;
