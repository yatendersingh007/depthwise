import { afterEach, describe, expect, it } from "vitest";
import { fakeFetch, freshBudgets, memorySnapshots } from "../data/fakeFetch.js";
import { SourceUnavailableError } from "../data/source.js";
import { CMC, CmcProvider, parseOverview } from "./index.js";

const GLOBAL = {
  status: { timestamp: "2026-11-21T10:00:00.000Z", error_code: 0, error_message: null },
  data: {
    btc_dominance: 58.21,
    eth_dominance: 11.4,
    active_cryptocurrencies: 9800,
    quote: {
      USD: {
        total_market_cap: 3.2e12,
        total_volume_24h: 1.1e11,
        total_market_cap_yesterday_percentage_change: -1.25,
        stablecoin_market_cap: 2.9e11,
        defi_market_cap: 1.2e11,
        last_updated: "2026-11-21T09:59:00.000Z",
      },
    },
  },
};

const LISTINGS = {
  status: { error_code: 0 },
  data: [
    { name: "Ethereum", symbol: "ETH", cmc_rank: 2, quote: { USD: { price: 3400, market_cap: 4.1e11, volume_24h: 2e10, percent_change_24h: 2.5 } } },
    { name: "Bitcoin", symbol: "BTC", cmc_rank: 1, quote: { USD: { price: 95000, market_cap: 1.9e12, volume_24h: 4e10, percent_change_24h: -0.8 } } },
    { name: "Broken", symbol: null, cmc_rank: 3 },
  ],
};

afterEach(() => {
  delete process.env.CMC_API_KEY;
  delete process.env.DISABLED_SOURCES;
});

describe("CoinMarketCap overview", () => {
  it("parses totals, dominance and the ranked top list", () => {
    const o = parseOverview(GLOBAL, LISTINGS as never);
    expect(o).toMatchObject({ totalMarketCap: 3.2e12, btcDominance: 58.21, ethDominance: 11.4, marketCapChange24hPct: -1.25 });
    expect(o.top.map((c) => c.symbol)).toEqual(["BTC", "ETH"]);
    expect(o.top[0]).toMatchObject({ rank: 1, price: 95000, change24hPct: -0.8 });
  });

  it("is off without CMC_API_KEY (the panel is hidden)", async () => {
    const p = new CmcProvider({ fetch: fakeFetch({}).fetch, budget: freshBudgets() });
    await expect(p.overview()).rejects.toBeInstanceOf(SourceUnavailableError);
  });

  it("sends the key in a header, makes two calls per refresh and caches for 10 minutes", async () => {
    process.env.CMC_API_KEY = "cmc-key";
    let t = Date.parse("2026-11-21T10:00:00Z");
    const f = fakeFetch({ "global-metrics": { body: GLOBAL }, "listings/latest": { body: LISTINGS } });
    const snapshots = memorySnapshots();
    const p = new CmcProvider({ fetch: f.fetch, now: () => t, budget: freshBudgets(() => t), snapshots });
    const first = await p.overview();
    expect(first.asOf).toBe(Date.parse("2026-11-21T09:59:00.000Z"));
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0].headers["X-CMC_PRO_API_KEY"]).toBe("cmc-key");
    expect(f.calls.every((c) => !c.url.includes("cmc-key"))).toBe(true);
    t += 9 * 60_000;
    await p.overview();
    expect(f.calls).toHaveLength(2);
    t += 2 * 60_000;
    await p.overview();
    expect(f.calls).toHaveLength(4);
    expect(snapshots.rows).toHaveLength(1);
  });

  it("serves the last overview, marked stale, when CMC reports an error", async () => {
    process.env.CMC_API_KEY = "k";
    let t = 0;
    let broken = false;
    const f = fakeFetch({
      "global-metrics": () => (broken ? { status: 401, body: { status: { error_code: 1002, error_message: "API key missing." } } } : { body: GLOBAL }),
      "listings/latest": { body: LISTINGS },
    });
    const p = new CmcProvider({ fetch: f.fetch, now: () => t, budget: freshBudgets(() => t) });
    await p.overview();
    broken = true;
    t += 11 * 60_000;
    const stale = await p.overview();
    expect(stale.stale).toBe(true);
    expect(stale.data.btcDominance).toBe(58.21);
  });

  it("pauses until the next UTC day when CMC answers 402, then stops calling and serves the last overview", async () => {
    process.env.CMC_API_KEY = "k";
    let t = Date.UTC(2026, 10, 29, 10, 0);
    let exhausted = false;
    const f = fakeFetch({
      "global-metrics": () => (exhausted ? { status: 402, body: { status: { error_code: 1006, error_message: "Your plan does not allow this." } } } : { body: GLOBAL }),
      "listings/latest": { body: LISTINGS },
    });
    const budget = freshBudgets(() => t);
    const p = new CmcProvider({ fetch: f.fetch, now: () => t, budget });
    await p.overview();
    exhausted = true;
    t += 11 * 60_000;
    const stale = await p.overview();
    expect(stale.stale).toBe(true);
    expect(stale.error).toBe("CoinMarketCap quota used up; paused until the next UTC day");
    expect(budget(CMC).pausedUntil).toBe(Date.UTC(2026, 10, 30));
    const calls = f.calls.length;
    // Hours later, still before midnight UTC: no request goes out.
    t += 9 * 3600_000;
    const still = await p.overview();
    expect(still.stale).toBe(true);
    expect(f.calls.length).toBe(calls);
    // After midnight the source is tried again.
    exhausted = false;
    t = Date.UTC(2026, 10, 30, 0, 5);
    expect((await p.overview()).stale).toBe(false);
  });

  it.each([1009, 1010, 1011])("reads error code %i as a spent quota, with the pause and message", async (code) => {
    process.env.CMC_API_KEY = "k";
    const t = Date.UTC(2026, 10, 29, 10, 0);
    const f = fakeFetch({
      "global-metrics": { status: 429, body: { status: { error_code: code, error_message: "limit" } }, headers: { "retry-after": "30" } },
      "listings/latest": { body: LISTINGS },
    });
    const budget = freshBudgets(() => t);
    const p = new CmcProvider({ fetch: f.fetch, now: () => t, budget });
    await expect(p.overview()).rejects.toMatchObject({ message: "CoinMarketCap quota used up; paused until the next UTC day" });
    expect(budget(CMC).pausedUntil).toBe(Date.UTC(2026, 10, 30));
  });

  it("pauses for one minute only on code 1008 (even with a long Retry-After), then retries", async () => {
    process.env.CMC_API_KEY = "k";
    let t = Date.UTC(2026, 10, 29, 10, 0);
    let limited = false;
    const f = fakeFetch({
      "global-metrics": () => (limited ? { status: 429, body: { status: { error_code: 1008, error_message: "per minute" } }, headers: { "retry-after": "3600" } } : { body: GLOBAL }),
      "listings/latest": { body: LISTINGS },
    });
    const budget = freshBudgets(() => t);
    const p = new CmcProvider({ fetch: f.fetch, now: () => t, budget });
    await p.overview();
    limited = true;
    t += 11 * 60_000;
    const stale = await p.overview();
    expect(stale.stale).toBe(true);
    expect(stale.data.btcDominance).toBe(58.21);
    expect(stale.error).toBe("CoinMarketCap rate limit reached; retrying in 1 minute");
    expect(budget(CMC).pausedUntil).toBe(t + 60_000);
    const calls = f.calls.length;
    // Inside the minute: no request goes out.
    t += 59_000;
    expect((await p.overview()).stale).toBe(true);
    expect(f.calls.length).toBe(calls);
    // After the minute the source is tried again and recovers.
    limited = false;
    t += 1_000;
    const fresh = await p.overview();
    expect(f.calls.length).toBeGreaterThan(calls);
    expect(fresh.stale).toBe(false);
  });

  it("reads code 1008 in a 200 body as a one minute pause, with Retry-After 60", async () => {
    process.env.CMC_API_KEY = "k";
    const t = Date.UTC(2026, 10, 29, 10, 0);
    const f = fakeFetch({ "global-metrics": { body: { status: { error_code: 1008, error_message: "per minute" } } }, "listings/latest": { body: LISTINGS } });
    const budget = freshBudgets(() => t);
    const p = new CmcProvider({ fetch: f.fetch, now: () => t, budget });
    await expect(p.overview()).rejects.toMatchObject({ status: 503, retryAfterMs: 60_000, message: "CoinMarketCap rate limit reached; retrying in 1 minute" });
    expect(budget(CMC).pausedUntil).toBe(t + 60_000);
  });

  it("pauses for 60 s on an HTTP 429 with no quota code", async () => {
    process.env.CMC_API_KEY = "k";
    const t = Date.UTC(2026, 10, 29, 10, 0);
    const f = fakeFetch({ "global-metrics": { status: 429, body: "slow down" }, "listings/latest": { body: LISTINGS } });
    const budget = freshBudgets(() => t);
    const p = new CmcProvider({ fetch: f.fetch, now: () => t, budget });
    await expect(p.overview()).rejects.toMatchObject({ status: 503, retryAfterMs: 60_000, message: "CoinMarketCap rate limit reached; retrying in 1 minute" });
    expect(budget(CMC).pausedUntil).toBe(t + 60_000);
  });

  it("reads a quota code in a 200 body too", async () => {
    process.env.CMC_API_KEY = "k";
    const t = Date.UTC(2026, 10, 29, 10, 0);
    const f = fakeFetch({ "global-metrics": { body: { status: { error_code: 1010, error_message: "monthly" } } }, "listings/latest": { body: LISTINGS } });
    const budget = freshBudgets(() => t);
    const p = new CmcProvider({ fetch: f.fetch, now: () => t, budget });
    await expect(p.overview()).rejects.toMatchObject({ message: expect.stringContaining("quota used up") });
    expect(budget(CMC).pausedUntil).toBe(Date.UTC(2026, 10, 30));
  });

  it("honours DISABLED_SOURCES", async () => {
    process.env.CMC_API_KEY = "k";
    process.env.DISABLED_SOURCES = "cmc";
    const p = new CmcProvider({ fetch: fakeFetch({}).fetch, budget: freshBudgets() });
    await expect(p.overview()).rejects.toMatchObject({ code: "source_disabled" });
  });
});
