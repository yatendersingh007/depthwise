import { afterEach, describe, expect, it } from "vitest";
import { fakeFetch, freshBudgets, memorySnapshots } from "../data/fakeFetch.js";
import { SourceUnavailableError } from "../data/source.js";
import { CmcProvider, parseOverview } from "./index.js";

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

  it("honours DISABLED_SOURCES", async () => {
    process.env.CMC_API_KEY = "k";
    process.env.DISABLED_SOURCES = "cmc";
    const p = new CmcProvider({ fetch: fakeFetch({}).fetch, budget: freshBudgets() });
    await expect(p.overview()).rejects.toMatchObject({ code: "source_disabled" });
  });
});
