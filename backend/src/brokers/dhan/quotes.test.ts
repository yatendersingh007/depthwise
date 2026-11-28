import { describe, expect, it } from "vitest";
import type { DhanInstrument } from "./instruments.js";
import { QuoteBatcher } from "./quotes.js";

const nse = (n: number): DhanInstrument => ({
  symbol: `S${n}`,
  segment: "NSE_EQ",
  securityId: String(1000 + n),
  instrument: "EQUITY",
  exchange: "NSE",
  name: "x",
  underlying: `S${n}`,
  assetClass: "stock",
  tickSize: 0.05,
  lotSize: 1,
  calendarId: "XNSE",
});

describe("QuoteBatcher cache", () => {
  it("keeps fresh rows and drops expired ones, so the cache does not grow with every symbol ever asked for", async () => {
    let t = 0;
    const b = new QuoteBatcher(async (list) => new Map(list.map((i) => [i, { last_price: 1 }])), { ttlMs: 4000, now: () => t });
    await b.get(Array.from({ length: 50 }, (_, i) => nse(i)));
    expect(b.cacheSize).toBe(50);
    t = 3999;
    await b.get([nse(100)]);
    expect(b.cacheSize).toBe(51);
    t = 10_000;
    await b.get([nse(101)]);
    expect(b.cacheSize).toBe(1);
  });
});
