import { afterEach, describe, expect, it } from "vitest";
import type { RawKline } from "../binance/rest.js";
import { WeightBudget } from "./budget.js";
import { ScreenerService } from "./service.js";
import { UpstreamError } from "./upstream.js";

const HOUR_MS = 3600_000;
const SYMBOLS = ["AAAUSDT", "BBBUSDT", "CCCUSDT", "USDCUSDT", "AAABTC"];

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(perMinute = 10_000) {
  let now = 200 * HOUR_MS + 50 * 60_000;
  const calls: string[] = [];
  const fetchJson = async <T>(path: string): Promise<T> => {
    calls.push(path);
    if (path === "/api/v3/ticker/24hr") {
      return SYMBOLS.map((symbol, i) => ({
        symbol,
        lastPrice: String(100 + i),
        openPrice: "100",
        highPrice: "110",
        lowPrice: "90",
        priceChangePercent: String(i),
        quoteVolume: String((i + 1) * 1000),
      })) as T;
    }
    const m = /symbol=(\w+)&interval=(\w+)&limit=(\d+)/.exec(path);
    if (!m) throw new Error(`unexpected ${path}`);
    if (m[1] === "CCCUSDT") throw new UpstreamError(400, "Invalid symbol");
    const step = m[2] === "1h" ? HOUR_MS : 4 * HOUR_MS;
    const limit = Number(m[3]);
    const lastOpen = Math.floor(now / step) * step;
    return Array.from({ length: limit }, (_, i): RawKline => {
      const t = lastOpen - (limit - 1 - i) * step;
      const p = String(90 - (lastOpen - t) / step / 10); // rising towards 90; the live ticker price (100+) tops it
      return [t, p, p, p, p, "10", t + step - 1, "0", 0, "0"];
    }) as T;
  };
  const budget = new WeightBudget(perMinute, () => now);
  const service = new ScreenerService({
    fetchJson,
    budget,
    now: () => now,
    loadSymbols: async () =>
      SYMBOLS.map((symbol) => ({ symbol, baseAsset: symbol.replace(/USDT$|BTC$/, ""), quoteAsset: symbol.endsWith("BTC") ? "BTC" : "USDT" })),
  });
  return { service, calls, advance: (ms: number) => (now += ms) };
}

let current: ScreenerService | null = null;
afterEach(() => current?.stop());

async function run(service: ScreenerService, ticks: number) {
  for (let i = 0; i < ticks; i++) {
    service.tick();
    await flush();
  }
}

describe("ScreenerService", () => {
  it("screens USDT pairs (no pegged coins) and fills metrics from cached klines", async () => {
    const { service, calls } = setup();
    current = service;
    service.touch();
    await run(service, 6);
    const { snapshot } = service.snapshot();
    expect(snapshot.rows.map((r) => r.symbol)).toEqual(["CCCUSDT", "BBBUSDT", "AAAUSDT"]);
    const a = snapshot.rows.find((r) => r.symbol === "AAAUSDT")!;
    expect(a.trend1h).toBe("up");
    expect(a.rsi4h).not.toBeNull();
    expect(snapshot.coverage).toEqual({ symbols: 3, ready1h: 2, ready4h: 2 });
    expect(calls.filter((c) => c.includes("CCCUSDT"))).toHaveLength(2); // one try per timeframe, then parked
    expect(snapshot.error).toBeNull();
  });

  it("refreshes incrementally when a new bar opens", async () => {
    const { service, calls, advance } = setup();
    current = service;
    service.touch();
    await run(service, 6);
    calls.length = 0;
    advance(15 * 60_000); // crosses into the next 1h bar, same 4h bar
    service.touch();
    await run(service, 3);
    const aaa1h = calls.find((c) => c.includes("AAAUSDT&interval=1h"));
    expect(aaa1h).toMatch(/limit=2$/);
    expect(calls.some((c) => c.includes("AAAUSDT&interval=4h"))).toBe(false);
  });

  it("never spends more than its budget", async () => {
    const { service, calls } = setup(20 + 80 + 2 * 2);
    current = service;
    service.touch();
    await run(service, 10);
    expect(calls.filter((c) => c.includes("/klines"))).toHaveLength(2);
    // The most traded pair's 1h candles load first.
    expect(calls.find((c) => c.includes("/klines"))).toContain("CCCUSDT&interval=1h");
  });

  it("only changes the ETag when data changes", async () => {
    const { service } = setup();
    current = service;
    service.touch();
    await run(service, 6);
    const first = service.snapshot().etag;
    expect(service.snapshot().etag).toBe(first);
    service.setDerivatives(new Map([["AAAUSDT", { fundingRate: 0.01, openInterestUsd: 5e6 }]]));
    const next = service.snapshot();
    expect(next.etag).not.toBe(first);
    expect(next.snapshot.rows.find((r) => r.symbol === "AAAUSDT")?.openInterestUsd).toBe(5e6);
  });
});
