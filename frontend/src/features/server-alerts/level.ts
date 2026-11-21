import { roundToTick } from "@/features/execution/rounding";
import { tickSizeFor } from "@/lib/markets";
import type { Interval } from "@/lib/types";

/** Pure helpers for creating price alerts from the chart and opening the app from a notification. */

/** Overlay id of the new-price-alert sheet opened from the chart (bell click, shortcut, menu). */
export const PRICE_ALERT_SHEET_ID = "price-alert-new";

/** What `openOverlay(PRICE_ALERT_SHEET_ID, data)` takes. */
export interface PriceAlertDraft {
  symbol: string;
  /** The chart's interval: stored as the alert's evaluation interval. */
  interval: Interval;
  /** Prefilled level (already tick-rounded when it came from a chart position). */
  price: number;
  /** Live last price: decides whether the alert waits for a rise or a fall. */
  refPrice: number;
}

/** "above" when the level is at or over the current price (the alert waits for a rise), else "below". */
export const directionFor = (level: number, refPrice: number): "above" | "below" => (level >= refPrice ? "above" : "below");

/** `price` rounded to the symbol's tick size, so a level picked on the chart is one the market can print. */
export function alertLevel(symbol: string, price: number): number {
  if (!Number.isFinite(price) || price <= 0) return price;
  const decimals = levelDecimals(symbol, price);
  return Number(roundToTick(price, tickSizeFor(symbol, price).toFixed(decimals)));
}

/** Fraction digits of the symbol's tick near `price` (2 for a 0.01 tick). */
export function levelDecimals(symbol: string, price: number): number {
  return Math.max(0, Math.round(-Math.log10(tickSizeFor(symbol, price > 0 ? price : 1))));
}

/** A level as plain input text: tick decimals, no grouping. */
export const levelText = (symbol: string, price: number) => price.toFixed(levelDecimals(symbol, price));

/** Smallest step for a level input on this symbol near `price`. */
export function levelStep(symbol: string, price: number): number {
  return tickSizeFor(symbol, price > 0 ? price : 1);
}

const SYMBOL_RE = /^[A-Z0-9]{2,20}$/;

/** The `?symbol=` deep link (sent by alert notifications), upper-cased and checked, or null. */
export function symbolFromSearch(search: string): string | null {
  let raw: string | null;
  try {
    raw = new URLSearchParams(search).get("symbol");
  } catch {
    return null;
  }
  const symbol = raw?.trim().toUpperCase() ?? "";
  return SYMBOL_RE.test(symbol) ? symbol : null;
}

/** The query string without `symbol`, for history.replaceState once the link has been used. */
export function searchWithoutSymbol(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("symbol");
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}
