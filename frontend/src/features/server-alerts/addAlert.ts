import { formatPrice } from "@/lib/format";
import type { Interval } from "@/lib/types";
import { directionFor } from "./level";
import type { LocalAlert } from "./local";
import type { AlertInput } from "./types";
import { CHARTS_ONLY_NOTE, isBinanceSpot, isChartsOnly, isUnservedSymbol, SPOT_ONLY_NOTE, UNSERVED_NOTE } from "@/lib/markets";

/**
 * How a new price alert is created, kept free of React so it can be tested: the hook in
 * hooks/useAlerts.ts supplies the dependencies. It never asks for browser notification
 * permission; that only happens from an explicit "Turn on notifications" button.
 */

export type { LocalAlert };

/** Options for a new price alert. */
export interface AddAlertOptions {
  /** Evaluation interval stored with the alert (the chart's interval). Default "1m". */
  interval?: Interval;
  /** Wait for a rise ("above") or a fall ("below"); by default decided from the live price. */
  direction?: "above" | "below";
}

/** Where a new alert ended up: on the server, or in this browser. */
export type AddedTo = "server" | "local";

export interface AddAlertDeps {
  signedIn: boolean;
  /** The symbol's live last price, or null when it isn't known. Never a rewound chart's price. */
  livePrice: (symbol: string) => number | null | Promise<number | null>;
  saveLocal: (alert: LocalAlert) => void;
  createServer: (input: AlertInput) => Promise<unknown>;
  /** The server refused: the alert was kept in this browser instead. */
  onServerError: (err: unknown) => void;
  newId: () => string;
  now: () => number;
}

const usable = (n: number | null | undefined): n is number => n != null && Number.isFinite(n) && n > 0;

/**
 * The price that decides whether an alert waits for a rise or a fall: always the live last
 * price when known, so a level picked on a rewound chart is not compared with a historical
 * close. `fallback` (what the caller saw) is used only when no live price is available.
 */
export async function liveRefPrice(livePrice: AddAlertDeps["livePrice"], symbol: string, fallback: number): Promise<number> {
  try {
    const live = await livePrice(symbol);
    if (usable(live)) return live;
  } catch {}
  return fallback;
}

/** How long a price seen on the ticker stream counts as the live price. */
export const STREAM_PRICE_MAX_AGE_MS = 10_000;

/** A price the ticker stream delivered, and when. */
export interface StreamedPrice {
  price: number;
  at: number;
}

/**
 * The streamed price for `symbol` while it is still live: the stream still follows the symbol and
 * the price arrived within STREAM_PRICE_MAX_AGE_MS. Anything older (say, left over from an alert
 * that fired hours ago and closed the stream) returns null so the caller fetches a fresh quote.
 */
export function freshStreamedPrice(
  cache: ReadonlyMap<string, StreamedPrice>,
  followed: ReadonlySet<string>,
  symbol: string,
  now: number,
): number | null {
  const hit = cache.get(symbol);
  if (!hit || !followed.has(symbol) || now - hit.at > STREAM_PRICE_MAX_AGE_MS) return null;
  return hit.price;
}

/** The server alert a quick price alert becomes. */
export function priceAlertInput(symbol: string, price: number, direction: "above" | "below", interval: Interval = "1m"): AlertInput {
  const up = direction === "above";
  return {
    name: `${symbol} ${up ? "rises to" : "falls to"} ${formatPrice(price)}`,
    symbol,
    interval,
    conditions: [{ kind: "price", op: up ? "crosses_above" : "crosses_below", value: price }],
    evaluateOn: "tick",
    triggerMode: "once",
    cooldownSec: 0,
    channels: ["push"],
    message: null,
    expiresAt: null,
    active: true,
  };
}

/** Creates a price alert at `price` (server when signed in, else this browser). */
export async function addPriceAlert(deps: AddAlertDeps, symbol: string, price: number, refPrice: number, opts: AddAlertOptions = {}): Promise<AddedTo> {
  // Alerts run on our own feeds only; an unserved symbol has none (data-lic-11).
  if (isUnservedSymbol(symbol)) throw new Error(UNSERVED_NOTE);
  // Indian market data (Dhan) is licensed for charts only: neither the server nor this device watches it.
  if (isChartsOnly(symbol)) throw new Error(CHARTS_ONLY_NOTE);
  const direction = opts.direction ?? directionFor(price, await liveRefPrice(deps.livePrice, symbol, refPrice));
  const keepLocal = () => deps.saveLocal({ id: deps.newId(), symbol, price, direction, createdAt: deps.now(), ...(opts.interval ? { interval: opts.interval } : {}) });
  if (!deps.signedIn) {
    keepLocal();
    return "local";
  }
  // The server only watches Binance spot pairs: skip the request it would refuse and keep a device alert.
  if (!isBinanceSpot(symbol)) {
    keepLocal();
    deps.onServerError(new Error(`${SPOT_ONLY_NOTE}.`));
    return "local";
  }
  try {
    await deps.createServer(priceAlertInput(symbol, price, direction, opts.interval));
    return "server";
  } catch (err) {
    keepLocal();
    deps.onServerError(err);
    return "local";
  }
}
