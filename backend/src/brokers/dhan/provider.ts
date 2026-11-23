import { dhanOwnerCredentials, dhanPublicFeedLicensed } from "../../config.js";
import type { ProviderInfo } from "../../exchanges/types.js";

/**
 * Dhan as a data provider (plain data, no adapter imports, so symbol parsing anywhere in the server
 * knows the DHAN: prefix). Registered by exchanges/registry.ts; the adapter is in ./adapter.ts.
 *
 * Dhan licenses its market data to the account holder for personal use. So by default the provider
 * is per-user: each signed-in user charts through their own Dhan login (or, for the owner emails,
 * the server's env login), and nothing one user's login fetched ever reaches another user. With
 * DHAN_PUBLIC_FEED_LICENSED (only once a vendor licence is on record) the owner's feed serves every
 * visitor as a shared provider; `perUser` is a live getter so flipping that switch needs no restart.
 */

/** Symbols after "DHAN:" (see instruments.ts): RELIANCE, M&M, RELIANCE.BSE, NIFTY-DEC26-FUT. */
export const DHAN_SYMBOL_RE = /^[A-Z0-9][A-Z0-9&_-]{0,29}(?:\.(?:BSE|MCX))?$/;

/** The owner's feed serves everyone: the licence switch is on and the owner's env login is complete. */
export const dhanPublicFeedActive = (): boolean => dhanPublicFeedLicensed() && dhanOwnerCredentials() !== null;

export const DHAN_PROVIDER: ProviderInfo = {
  exchange: "dhan",
  label: "Dhan",
  prefix: "DHAN",
  attribution: { text: "NSE, BSE and MCX data through your Dhan account", url: "https://dhanhq.co/docs/v2/" },
  feed: "live",
  delaySec: 0,
  // Served to each account holder from their own login (or, with a vendor licence, publicly).
  commercialUse: true,
  assetClasses: ["index", "stock", "etf", "commodity"],
  capabilities: ["candles", "tickers", "depth"],
  timezone: "Asia/Kolkata",
  calendarId: "XNSE",
  defaultQuote: "INR",
  // Dhan Data APIs: 5 requests/s, 100k/day per account (quotes 1/s, paced in ./session.ts).
  budget: { perMinute: 300, perDay: 100_000 },
  symbolPattern: DHAN_SYMBOL_RE,
  perUser: true,
  chartsOnly: true,
};

/** Makes `info.perUser` follow the licence switch (true unless the owner's feed is public). */
export function livePerUser<T extends ProviderInfo>(info: T): T {
  Object.defineProperty(info, "perUser", { get: () => !dhanPublicFeedActive(), enumerable: true, configurable: true });
  return info;
}
