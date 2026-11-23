import { afterEach, describe, expect, it } from "vitest";
import { alertInputSchema } from "../alerts/schema.js";
import { isUnservedSymbol } from "../exchanges/symbols.js";
import { CAPABILITIES, entitled, PLANS, type SourceEntitlement } from "../plans.js";
import { startTestApp } from "../test/harness.js";

const saved = PLANS.free.limits.sources;
afterEach(() => {
  (PLANS.free.limits as { sources: typeof saved }).sources = saved;
});

/** Swaps the free plan's Binance entitlement for a test. */
function freeBinance(e: SourceEntitlement) {
  (PLANS.free.limits as { sources: typeof saved }).sources = { ...saved, binance: e };
}

describe("per-source entitlements", () => {
  it("gives every plan the full Binance set and keeps dev venues to the basics", () => {
    for (const plan of ["free", "pro", undefined, "unknown"]) {
      for (const c of CAPABILITIES) expect(entitled(plan, "binance", c), `${plan} ${c}`).toBe(true);
    }
    expect(entitled("pro", "bybit", "candles")).toBe(true);
    expect(entitled("pro", "bybit", "orderflow")).toBe(false);
    expect(entitled("pro", "nowhere", "candles")).toBe(false);
  });

  it("gates order book, order flow and liquidations REST on the plan's capabilities", async () => {
    freeBinance({ feed: "live", capabilities: ["candles", "tickers"] });
    const app = await startTestApp();
    try {
      const c = app.client();
      for (const path of [
        "/api/depth?symbol=BTCUSDT",
        "/api/trades?symbol=BTCUSDT",
        "/api/orderflow/heatmap?symbol=BTCUSDT",
        "/api/markets/derivs/liquidations",
        "/api/markets/derivs/summary?symbol=BTCUSDT",
      ]) {
        const res = await c.get(path);
        expect(res.status, path).toBe(403);
        expect(res.body.code, path).toBe("not_entitled");
      }
    } finally {
      await app.close();
    }
  });
});

describe("unserved symbols (data-lic-11)", () => {
  it("recognises symbols we have no feed for", () => {
    expect(isUnservedSymbol("NSE:NIFTY")).toBe(true);
    expect(isUnservedSymbol("NASDAQ:AAPL")).toBe(true);
    expect(isUnservedSymbol("BTCUSDT")).toBe(false);
    expect(isUnservedSymbol("BYBIT:BTCUSDT")).toBe(false);
    expect(isUnservedSymbol("OKX:ETHUSDT.P")).toBe(false);
  });

  it("refuses alerts on them with a clear message", () => {
    const base = { interval: "1h", conditions: [{ kind: "price", op: "crosses_above", value: 1 }] };
    const res = alertInputSchema.safeParse({ ...base, symbol: "NSE:NIFTY" });
    expect(res.success).toBe(false);
    expect(JSON.stringify(res.error?.issues)).toMatch(/no data feed/);
    const bad = alertInputSchema.safeParse({ ...base, symbol: "bad symbol" });
    expect(JSON.stringify(bad.error?.issues)).toMatch(/Invalid symbol/);
  });
});
