import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assetClassOf,
  currencyOf,
  decimalsOf,
  EXCHANGES,
  getVenues,
  isUnservedSymbol,
  loadInstrument,
  loadVenues,
  parseSymbol,
  formatPriceFor,
  pricePrecisionFor,
  qualify,
  rememberInstruments,
  setVenues,
  splitPair,
  tickSizeFor,
  timezoneOf,
  toOfferedVenue,
  tryParseSymbol,
  venuesFromRows,
} from "./markets";

const ROWS = [
  {
    exchange: "binance",
    market: "spot",
    label: "Binance Spot",
    attribution: { text: "Binance public market data", url: "https://developers.binance.com/" },
    feed: "live",
    delaySec: 0,
    provider: { label: "Binance", prefix: "BINANCE", commercialUse: true, assetClasses: ["crypto"], timezone: "UTC", calendarId: "24x7", defaultQuote: "USDT" },
  },
  { exchange: "binance", market: "perp", feed: "live", delaySec: 0, provider: { prefix: "BINANCE", assetClasses: ["crypto"] } },
  {
    exchange: "nsevendor",
    market: "spot",
    attribution: { text: "Data: a licensed vendor", url: "https://example.com/" },
    feed: "delayed",
    delaySec: 900,
    provider: { label: "NSE", prefix: "NSE", commercialUse: true, assetClasses: ["stock", "index"], timezone: "Asia/Kolkata", calendarId: "XNSE", defaultQuote: "INR" },
  },
  { exchange: 42, market: "spot" },
];

afterEach(() => setVenues([]));

describe("venue list from /exchanges (data-step-1)", () => {
  it("groups rows per provider, keeping server order and facts", () => {
    const list = venuesFromRows(ROWS);
    expect(list.map((v) => [v.id, v.short, v.markets])).toEqual([
      ["binance", "BINANCE", ["spot", "perp"]],
      ["nsevendor", "NSE", ["spot"]],
    ]);
    expect(list[1]).toMatchObject({ assetClasses: ["stock", "index"], timezone: "Asia/Kolkata", calendarId: "XNSE", defaultQuote: "INR", feed: "delayed", delaySec: 900 });
    expect(venuesFromRows("nope")).toEqual([]);
  });

  it("loads once and falls back to the build list when the server cannot answer", async () => {
    const failing = vi.fn(async () => new Response("down", { status: 503 }));
    expect(await loadVenues(failing as unknown as typeof fetch)).toBe(EXCHANGES);
    const ok = vi.fn(async () => new Response(JSON.stringify(ROWS), { status: 200 }));
    const list = await loadVenues(ok as unknown as typeof fetch);
    expect(list.map((v) => v.id)).toEqual(["binance", "nsevendor"]);
    expect(getVenues()).toBe(list);
    expect(String((ok.mock.calls[0] as unknown[])[0])).toMatch(/\/api\/markets\/exchanges$/);
  });
});

describe("symbols without a silent Binance fallback (data-step-1b)", () => {
  it("keeps an unknown prefix as its own venue and refuses it in tryParseSymbol", () => {
    expect(parseSymbol("NSE:RELIANCE")).toEqual({ exchange: "nse", market: "spot", symbol: "RELIANCE" });
    expect(tryParseSymbol("NSE:RELIANCE")).toBeNull();
    expect(tryParseSymbol("BYBIT:BTCUSDT.P")).toEqual({ exchange: "bybit", market: "perp", symbol: "BTCUSDT" });
    expect(isUnservedSymbol("NSE:RELIANCE")).toBe(true);
    // Not a crypto venue we know: never rewritten to Binance.
    expect(toOfferedVenue("NSE:RELIANCE")).toBe("NSE:RELIANCE");
    expect(toOfferedVenue("KRAKEN:XBTUSD")).toBe("KRAKEN:XBTUSD");
  });

  it("parses the wider grammar and the server's own prefixes", () => {
    setVenues(venuesFromRows(ROWS));
    expect(parseSymbol("NSE:M&M")).toEqual({ exchange: "nsevendor", market: "spot", symbol: "M&M" });
    expect(parseSymbol("nse:bajaj-auto")).toEqual({ exchange: "nsevendor", market: "spot", symbol: "BAJAJ-AUTO" });
    expect(qualify({ exchange: "nsevendor", market: "spot", symbol: "M&M" })).toBe("NSE:M&M");
    expect(isUnservedSymbol("NSE:INFY")).toBe(false);
    expect(splitPair("NSE:INFY")).toEqual({ base: "INFY", quote: "" });
    expect(currencyOf("NSE:INFY")).toBe("INR");
    expect(timezoneOf("NSE:INFY")).toBe("Asia/Kolkata");
    expect(assetClassOf("NSE:INFY")).toBe("stock");
    expect(parseSymbol("OKX:ETHUSDT.P")).toEqual({ exchange: "okx", market: "perp", symbol: "ETHUSDT" });
  });
});

describe("instruments: tick size, currency and clock (data-step-6)", () => {
  it("uses the venue's tick size once the instrument is known", () => {
    expect(tickSizeFor("SHIBUSDT", 0.00001234)).toBe(1e-8);
    rememberInstruments([{ id: "SHIBUSDT", baseAsset: "SHIB", quoteAsset: "USDT", tickSize: 0.00000001 }]);
    rememberInstruments([{ id: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", tickSize: 0.1, currency: "USDT", timezone: "UTC" }]);
    expect(tickSizeFor("BTCUSDT", 90_000)).toBe(0.1);
    expect(pricePrecisionFor("BTCUSDT", 90_000)).toBe(1);
    expect(pricePrecisionFor("ETHUSDT", 3000)).toBe(2); // not loaded: magnitude-based
    expect(currencyOf("BTCUSDT")).toBe("USDT");
    expect(currencyOf("ETHBTC")).toBe("BTC");
  });

  it("loads an instrument once and caches it", async () => {
    const body = { id: "OKX:ETHUSDT.P", exchange: "okx", market: "perp", symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", currency: "USDT", assetClass: "crypto", tickSize: 0.01, timezone: "UTC", calendarId: "24x7", feed: "live", delaySec: 0 };
    const f = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    const a = await loadInstrument("OKX:ETHUSDT.P", f as unknown as typeof fetch);
    const b = await loadInstrument("OKX:ETHUSDT.P", f as unknown as typeof fetch);
    expect(a).toMatchObject({ tickSize: 0.01, currency: "USDT" });
    expect(b).toBe(a);
    expect(f).toHaveBeenCalledTimes(1);
    expect(String((f.mock.calls[0] as unknown[])[0])).toMatch(/\/api\/instrument\?symbol=OKX%3AETHUSDT.P$/);
    expect(await loadInstrument("NOPE", (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch)).toBeNull();
  });

  it("counts decimals of price steps", () => {
    expect([0.01, 0.5, 5, 1e-8, 0.0001, 0.05].map(decimalsOf)).toEqual([2, 1, 0, 8, 4, 2]);
    // Steps that aren't powers of ten keep every digit (100.25 must not show as 100.3).
    expect([0.25, 0.025, 0.0005, 2.5, 0.1 + 0.2].map(decimalsOf)).toEqual([2, 3, 4, 1, 1]);
    expect([0, -1, Infinity, 1e-14].map(decimalsOf)).toEqual([0, 0, 0, 12]);
  });
});

describe("price text per symbol", () => {
  it("uses the loaded instrument's tick, and two decimals for an Indian market whose instrument is not loaded yet", () => {
    expect(formatPriceFor("DHAN:SBIN", 857.25)).toBe("857.25"); // not loaded: rupees and paise
    rememberInstruments([{ id: "DHAN:NIFTY", baseAsset: "NIFTY", quoteAsset: "INR", tickSize: 0.05, timezone: "Asia/Kolkata" }]);
    expect(formatPriceFor("DHAN:NIFTY", 25607.2)).toBe("25,607.20");
    expect(pricePrecisionFor("DHAN:NIFTY", 25607.2)).toBe(2);
    expect(formatPriceFor("XYZUSDT", 857.25)).toBe("857.250"); // crypto, not loaded: magnitude rule as before
    rememberInstruments([{ id: "DOGEUSDT", baseAsset: "DOGE", quoteAsset: "USDT", tickSize: 0.00001 }]);
    expect(formatPriceFor("DOGEUSDT", 0.08123)).toBe("0.08123");
  });
});
