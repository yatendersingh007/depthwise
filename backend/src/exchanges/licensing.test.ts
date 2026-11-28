import { afterEach, describe, expect, it } from "vitest";
import { startTestApp } from "../test/harness.js";
import { enabledExchanges, feedStamp, getAdapter, isSourceEnabled, isVenueEnabled, PROVIDERS, VenueDisabledError } from "./index.js";

const FLAG = "ENABLE_NONCOMMERCIAL_VENUES";
const saved = process.env[FLAG];

afterEach(() => {
  delete process.env.DISABLED_SOURCES;
  if (saved === undefined) delete process.env[FLAG];
  else process.env[FLAG] = saved;
});

describe("venue licensing gate", () => {
  // Dhan is each user's own broker login (licensed to them, served per user), so it is on by default.
  it("serves only commercially licensed venues by default", () => {
    delete process.env[FLAG];
    expect(enabledExchanges()).toEqual(["binance", "dhan"]);
    expect(isVenueEnabled("bybit")).toBe(false);
    expect(isVenueEnabled("okx")).toBe(false);
    expect(() => getAdapter("bybit", "spot")).toThrow(VenueDisabledError);
    expect(() => getAdapter("okx", "perp")).toThrow(VenueDisabledError);
    expect(getAdapter("binance", "spot").exchange).toBe("binance");
  });

  it("words the Dhan attribution as data via Dhan, not through the reader's own account", () => {
    expect(PROVIDERS.dhan.attribution.text).toBe("NSE, BSE and MCX data via Dhan");
  });

  it("turns Bybit and OKX on only with the development flag", () => {
    process.env[FLAG] = "1";
    expect(enabledExchanges()).toEqual(["binance", "bybit", "okx", "dhan"]);
    process.env[FLAG] = "false";
    expect(enabledExchanges()).toEqual(["binance", "dhan"]);
  });

  it("gives every venue an attribution and a freshness stamp", () => {
    for (const p of Object.values(PROVIDERS)) {
      expect(p.attribution.text).toBeTruthy();
      expect(p.attribution.url).toMatch(/^https:\/\//);
    }
    const s = feedStamp("binance", 123);
    expect(s).toEqual({ source: "binance", feed: "live", delaySec: 0, asOf: 123 });
  });
});

describe("market routes with the gate off", () => {
  it("lists only Binance (and the per-user Dhan feed) on /exchanges, each with an attribution object", async () => {
    delete process.env[FLAG];
    const app = await startTestApp();
    try {
      const res = await app.client().get("/api/markets/exchanges");
      expect(res.status).toBe(200);
      const list = res.body as { exchange: string; market: string; attribution: { text: string; url: string }; feed: string }[];
      expect(list.length).toBeGreaterThan(0);
      expect(new Set(list.map((v) => v.exchange))).toEqual(new Set(["binance", "dhan"]));
      for (const v of list) {
        expect(v.attribution).toEqual({ text: expect.any(String), url: expect.stringMatching(/^https:\/\//) });
        expect(v.feed).toBe("live");
      }
    } finally {
      await app.close();
    }
  });

  it("rejects Bybit and OKX symbols on every market endpoint", async () => {
    delete process.env[FLAG];
    const app = await startTestApp();
    try {
      const c = app.client();
      for (const path of [
        "/api/klines?symbol=BYBIT:BTCUSDT&interval=1h",
        "/api/klines?symbol=OKX:BTCUSDT&interval=1h",
        "/api/klines?symbol=OKX:ETHUSDT.P&interval=1h",
        "/api/klines?symbol=BTCUSDT&exchange=bybit&interval=1h",
        "/api/trades?symbol=BYBIT:BTCUSDT",
        "/api/depth?symbol=OKX:BTCUSDT",
        "/api/symbols?exchange=okx",
        "/api/symbols?exchange=bybit&market=perp",
      ]) {
        const res = await c.get(path);
        expect(res.status, path).toBe(400);
        expect(res.body.code, path).toBe("venue_disabled");
      }
      // Disabled venues are dropped from a mixed ticker request instead of being fetched.
      const tickers = await c.get("/api/tickers?symbols=BYBIT:BTCUSDT,OKX:SOLUSDT.P");
      expect(tickers.status).toBe(200);
      expect(tickers.body).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it("mounts the cross-venue aggregate routes only with the flag on", async () => {
    delete process.env[FLAG];
    const off = await startTestApp();
    try {
      expect((await off.client().get("/api/markets/aggregate/volume")).status).toBe(404);
    } finally {
      await off.close();
    }
    process.env[FLAG] = "1";
    const on = await startTestApp();
    try {
      // Route exists: a missing base is a validation error, answered before any upstream call.
      expect((await on.client().get("/api/markets/aggregate/volume")).status).toBe(400);
      const res = await on.client().get("/api/markets/exchanges");
      expect(new Set((res.body as { exchange: string }[]).map((v) => v.exchange))).toEqual(new Set(["binance", "bybit", "okx", "dhan"]));
    } finally {
      await on.close();
    }
  });
});

describe("DISABLED_SOURCES kill switch on direct-source routes", () => {
  it("isSourceEnabled follows the venue gate for venues and DISABLED_SOURCES for other sources", () => {
    delete process.env[FLAG];
    expect(isSourceEnabled("binance")).toBe(true);
    expect(isSourceEnabled("bybit")).toBe(false);
    expect(isSourceEnabled("acme")).toBe(true);
    process.env.DISABLED_SOURCES = "binance, acme";
    expect(isSourceEnabled("binance")).toBe(false);
    expect(isSourceEnabled("acme")).toBe(false);
  });

  it("refuses the derivatives, screener and order-flow routes while Binance is switched off", async () => {
    process.env.DISABLED_SOURCES = "binance";
    const app = await startTestApp();
    try {
      const c = app.client();
      for (const path of [
        "/api/markets/derivs/summary?symbol=BTCUSDT",
        "/api/markets/derivs/funding?symbol=BTCUSDT",
        "/api/markets/derivs/liquidations?symbol=BTCUSDT",
        "/api/screener",
        "/api/orderflow/heatmap?symbol=BTCUSDT",
        "/api/orderflow/footprint?symbol=BTCUSDT",
      ]) {
        const res = await c.get(path);
        expect(res.status, path).toBe(400);
        expect(res.body.code, path).toBe("venue_disabled");
      }
    } finally {
      await app.close();
    }
  });
});
