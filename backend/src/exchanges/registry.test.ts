import { afterEach, describe, expect, it, vi } from "vitest";
import { CALENDARS } from "../calendar/calendar.js";
import { calendarForSymbol, openCacheSeconds } from "../calendar/index.js";
import { SYMBOL_RE } from "../config.js";
import { startTestApp } from "../test/harness.js";
import { sessionWindowEnd } from "./paging.js";
import { instrumentOf, isExchange, isVenueEnabled, PROVIDERS, providerByPrefix, registerProvider, unregisterProvider } from "./registry.js";
import { isUnservedSymbol, parseMarketRef, qualify } from "./symbols.js";
import type { ProviderInfo } from "./types.js";

vi.mock("../binance/rest.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../binance/rest.js")>();
  return {
    ...actual,
    getSymbols: vi.fn(async () => [
      { symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", tickSize: 0.01 },
      { symbol: "ETHBTC", baseAsset: "ETH", quoteAsset: "BTC", tickSize: 0.00001 },
    ]),
  };
});

const NSE_TEST: ProviderInfo = {
  exchange: "nsetest",
  label: "NSE (test)",
  prefix: "NSE",
  attribution: { text: "Test vendor", url: "https://example.com/" },
  feed: "delayed",
  delaySec: 900,
  commercialUse: true,
  assetClasses: ["stock", "index"],
  capabilities: ["candles", "tickers"],
  timezone: "Asia/Kolkata",
  calendarId: "XNSE",
  defaultQuote: "INR",
  requiresEnv: "NSETEST_API_KEY",
  symbolPattern: /^[A-Z0-9][A-Z0-9&-]{0,19}$/,
};

afterEach(() => {
  delete process.env.NSETEST_API_KEY;
  if (Object.hasOwn(PROVIDERS, "nsetest")) unregisterProvider("nsetest");
});

describe("provider registry", () => {
  it("has the built-in crypto venues as plain data", () => {
    expect(isExchange("binance")).toBe(true);
    expect(PROVIDERS.binance).toMatchObject({ prefix: "BINANCE", assetClasses: ["crypto", "commodity", "stock", "etf"], calendarId: "24x7", timezone: "UTC", defaultQuote: "USDT" });
    expect(providerByPrefix("okx")?.exchange).toBe("okx");
    expect(() => unregisterProvider("binance")).toThrow();
  });

  it("refuses unknown prefixes instead of falling back to Binance", () => {
    expect(parseMarketRef("NSE:RELIANCE")).toBeNull();
    expect(isUnservedSymbol("NSE:RELIANCE")).toBe(true);
    expect(isUnservedSymbol("BINANCE:BTCUSDT")).toBe(false);
  });

  it("registers a provider whose symbols need the wider grammar, enabled only when its key is set", () => {
    registerProvider(NSE_TEST);
    expect(parseMarketRef("NSE:M&M")).toEqual({ exchange: "nsetest", market: "spot", symbol: "M&M" });
    expect(parseMarketRef("nse:bajaj-auto")).toEqual({ exchange: "nsetest", market: "spot", symbol: "BAJAJ-AUTO" });
    expect(parseMarketRef("NSE:BAD/SYMBOL")).toBeNull();
    expect(qualify({ exchange: "nsetest", market: "spot", symbol: "M&M" })).toBe("NSE:M&M");
    expect(isUnservedSymbol("NSE:RELIANCE")).toBe(false);
    // Crypto venues keep their strict pattern.
    expect(parseMarketRef("BINANCE:BTC-USDT")).toBeNull();
    expect(isVenueEnabled("nsetest")).toBe(false);
    process.env.NSETEST_API_KEY = "k";
    expect(isVenueEnabled("nsetest")).toBe(true);
    process.env.DISABLED_SOURCES = "nsetest";
    expect(isVenueEnabled("nsetest")).toBe(false);
    delete process.env.DISABLED_SOURCES;
    expect(calendarForSymbol("NSE:INFY").id).toBe("XNSE");
  });

  it("widens the shared symbol pattern to qualified and punctuated ids", () => {
    for (const ok of ["BTCUSDT", "OKX:ETHUSDT.P", "NSE:M&M", "NYSE:BRK.B", "FX:EUR_USD"]) expect(SYMBOL_RE.test(ok)).toBe(true);
    for (const bad of ["btcusdt", "BTC/USDT", "A", "NSE:", ":X"]) expect(SYMBOL_RE.test(bad)).toBe(false);
  });

  it("builds instruments from listings plus provider defaults", () => {
    registerProvider(NSE_TEST);
    expect(instrumentOf({ symbol: "INFY", baseAsset: "INFY", quoteAsset: "INR", exchange: "nsetest", market: "spot", native: "INFY", tickSize: 0.05 }, "NSE:INFY")).toEqual({
      id: "NSE:INFY",
      exchange: "nsetest",
      market: "spot",
      symbol: "INFY",
      native: "INFY",
      baseAsset: "INFY",
      quoteAsset: "INR",
      currency: "INR",
      assetClass: "stock",
      tickSize: 0.05,
      timezone: "Asia/Kolkata",
      calendarId: "XNSE",
      feed: "delayed",
      delaySec: 900,
    });
    expect(instrumentOf({ symbol: "X", baseAsset: "X", quoteAsset: "USDT", exchange: "binance", market: "spot", native: "X" }, "X").tickSize).toBeNull();
  });
});

describe("calendar-aware caching and paging", () => {
  const utc = (s: string) => Date.parse(s);

  it("gives live answers 2 s while trading and up to an hour while shut", () => {
    expect(openCacheSeconds(CALENDARS["24x7"], utc("2026-11-22T12:00:00Z"))).toBe(2);
    expect(openCacheSeconds(CALENDARS.XNSE, utc("2026-11-23T05:00:00Z"))).toBe(2); // Monday session
    expect(openCacheSeconds(CALENDARS.XNSE, utc("2026-11-21T05:00:00Z"))).toBe(3600); // Saturday
    expect(openCacheSeconds(CALENDARS.XNSE, utc("2026-11-23T03:35:00Z"))).toBe(600); // 10 min before the open
  });

  it("sizes forward windows by session bars, never by plain clock time alone", () => {
    const start = utc("2026-11-23T03:45:00Z");
    const MIN = 60_000;
    // 24/7: plain clock windows, as before.
    expect(sessionWindowEnd(CALENDARS["24x7"], start, 1000, "1m")).toBe(start + 1000 * MIN - 1);
    // NSE 1m: 980 bars at 375 a day reach the third session (Tue 24 Nov is a holiday).
    const end = sessionWindowEnd(CALENDARS.XNSE, start, 1000, "1m");
    expect(new Date(end).toISOString().slice(0, 10)).toBe("2026-11-26");
  });
});

describe("instrument routes", () => {
  it("serves one instrument with its tick size, currency and clock, and lists them in /symbols", async () => {
    const app = await startTestApp();
    try {
      const one = await app.client().get("/api/instrument?symbol=BTCUSDT");
      expect(one.status).toBe(200);
      expect(one.body).toMatchObject({ id: "BTCUSDT", exchange: "binance", currency: "USDT", tickSize: 0.01, assetClass: "crypto", timezone: "UTC", calendarId: "24x7", feed: "live" });
      expect((await app.client().get("/api/instrument?symbol=NOPEUSDT")).status).toBe(404);
      expect((await app.client().get("/api/instrument?symbol=NSE:RELIANCE")).status).toBe(400);

      const list = await app.client().get("/api/symbols?quote=BTC");
      expect(list.body).toEqual([expect.objectContaining({ symbol: "ETHBTC", tickSize: 0.00001, currency: "BTC", calendarId: "24x7" })]);

      const venues = await app.client().get("/api/markets/exchanges");
      const binance = (venues.body as { exchange: string; provider: Record<string, unknown> }[]).find((v) => v.exchange === "binance")!;
      expect(binance.provider).toMatchObject({ prefix: "BINANCE", assetClasses: ["crypto", "commodity", "stock", "etf"], defaultQuote: "USDT", timezone: "UTC", calendarId: "24x7", perUser: false });
    } finally {
      await app.close();
    }
  });
});
