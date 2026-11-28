import type { Request } from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { breakerFor } from "../exchanges/breaker.js";
import { startTestApp } from "../test/harness.js";
import { marketCost } from "./marketLimit.js";

/**
 * Security validation C, lead 13: anonymous /api/tickers lists of 20 or fewer symbols are one uncached
 * Binance call each, charged one unit by the per-IP limiter. How much Binance request weight that call
 * costs is a vendor fact no local fake can supply, so the fake venue below takes it as a parameter and
 * the test measures where the shared breaker trips for each value. No network: global fetch is stubbed
 * for everything but the in-process test server.
 */

const BREAKER_TRIPS_AT = 6000 * 0.8;
const realFetch = globalThis.fetch;
let app: Awaited<ReturnType<typeof startTestApp>> | undefined;

// One frozen clock for the whole file: the breaker keeps the clock it was created with, and the weight
// window and the limiter window must not roll mid run. Each run sets its own minute (see drive).
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await app?.close();
  app = undefined;
});

/** A Binance whose used-weight counter grows by `weightPerCall` on every 24hr ticker call. */
function fakeBinance(weightPerCall: number) {
  let used = 0;
  let calls = 0;
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = String(typeof input === "object" && "url" in input ? input.url : input);
    if (url.startsWith(app!.base)) return realFetch(input as string, init);
    calls++;
    used += weightPerCall;
    const symbols = JSON.parse(new URL(url).searchParams.get("symbols") ?? "[]") as string[];
    const body = symbols.map((symbol) => ({ symbol, lastPrice: "1", openPrice: "1", highPrice: "1", lowPrice: "1", priceChangePercent: "0", quoteVolume: "1" }));
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "x-mbx-used-weight-1m": String(used) } }));
  });
  return { calls: () => calls, used: () => used };
}

/** The n-th list of 20 distinct made-up symbols (every list is a different upstream request). */
const list = (n: number) => Array.from({ length: 20 }, (_, i) => `ABC${n}X${i}USDT`).join(",");

/** `minute` keeps each run in its own minute, so the breaker's weight window starts empty. */
async function drive(weightPerCall: number, minute: number) {
  vi.setSystemTime(new Date(Date.UTC(2026, 5, 15, 10, minute, 5)));
  app = await startTestApp();
  const venue = fakeBinance(weightPerCall);
  const client = app.client();
  let firstThrottled: number | null = null;
  let limited = 0;
  for (let n = 1; n <= 700; n++) {
    const r = await client.get(`/api/tickers?symbols=${list(n)}`);
    if (r.status === 429) limited++;
    else if (r.status === 503 && firstThrottled === null) firstThrottled = n;
  }
  return { venue, firstThrottled, limited };
}

describe("lead 13: tickers weight against the shared Binance breaker", () => {
  // The Binance Spot docs list weight 2 for 1 to 20 symbols on ticker/24hr (read from the docs, not
  // verifiable offline: re-check when this test is touched). Everything below is relative to that number.
  it("at the documented weight of 2, one IP at the limiter ceiling leaves the shared breaker closed", async () => {
    const { venue, limited, firstThrottled } = await drive(2, 0);
    expect(limited).toBeGreaterThan(0); // the 600 per minute limiter did engage
    expect(firstThrottled).toBeNull();
    expect(breakerFor("Binance").blockedFor()).toBe(0);
    expect(venue.used()).toBeLessThan(BREAKER_TRIPS_AT * 0.75);
  }, 30_000);

  it("measures how heavy a call must be before one IP can trip the breaker (printed, not asserted)", async () => {
    const rows: string[] = [];
    let minute = 10;
    for (const w of [4, 8, 20, 40]) {
      const { firstThrottled, venue } = await drive(w, minute++);
      rows.push(`W=${w}: weight after the 600 request ceiling ${venue.used()} of 6000, breaker first refuses request #${firstThrottled ?? "never"}`);
      await app?.close();
      app = undefined;
    }
    console.log(`[lead 13] ${rows.join("; ")}`);
  }, 60_000);
});

describe("lead 11/13: the limiter charge matches what the klines handler will fetch", () => {
  const cost = (path: string, query: Record<string, unknown>) => marketCost({ path, query } as unknown as Request);
  it("charges at least one unit per 1000 candles the handler can ask for, whatever the spelling", () => {
    for (const path of ["/klines", "/klines/", "/Klines", "/KLINES//", "/delta/"]) {
      expect(cost(path, { limit: "5000" })).toBe(5);
      expect(cost(path, { limit: "5e3" })).toBe(5); // the handler's Number() reads this as 5000 too
      expect(cost(path, { limit: "0x1388" })).toBe(5);
      expect(cost(path, { limit: "999999999" })).toBeGreaterThanOrEqual(5); // the handler clamps to 5000
    }
    // The handler reads a repeated limit as missing (default 500, one page), and so does the charge.
    expect(cost("/klines", { limit: ["5000", "5000"] })).toBe(1);
  });
});
