import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { fakeFetch, freshBudgets, memorySnapshots, type FakeAnswer } from "./fakeFetch.js";
import { dataRouter } from "./routes.js";
import { createDataServices } from "./services.js";

/**
 * The remaining /api/data panels (aggregate, fx news, the macro boards, fundamentals): the happy
 * envelope, a missing key or switched-off source (503 with a code), a bad request (400/404) and
 * the mapping of an upstream failure. Every source is answered by fakeFetch; nothing reaches the network.
 */

const NEWS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Streaming Forex News</title>
  <item>
    <title>Dollar ends flat</title>
    <link>/news/dollar-ends-flat/1</link>
    <pubDate>Fri, 20 Nov 2026 20:59:51 +0000</pubDate>
    <description><![CDATA[<p>Markets waited.</p>]]></description>
  </item>
</channel></rss>`;

const FX = {
  amount: 1,
  base: "USD",
  start_date: "2026-11-11",
  end_date: "2026-11-20",
  rates: {
    "2026-11-19": { EUR: 0.8, JPY: 150, GBP: 0.75, INR: 88, CHF: 0.88, AUD: 1.5, CAD: 1.4, CNY: 7.1 },
    "2026-11-20": { EUR: 0.78125, JPY: 151.5, GBP: 0.75, INR: 88.2, CHF: 0.88, AUD: 1.5, CAD: 1.4, CNY: 7.1 },
  },
};

const entry = (date: string, two: number, ten: number) =>
  `<entry><content type="application/xml"><m:properties><d:Id m:type="Edm.Int32">1</d:Id><d:NEW_DATE m:type="Edm.DateTime">${date}T00:00:00</d:NEW_DATE><d:BC_3MONTH m:type="Edm.Double">4.1</d:BC_3MONTH><d:BC_2YEAR m:type="Edm.Double">${two}</d:BC_2YEAR><d:BC_5YEAR m:type="Edm.Double">3.9</d:BC_5YEAR><d:BC_10YEAR m:type="Edm.Double">${ten}</d:BC_10YEAR><d:BC_30YEAR m:type="Edm.Double" m:null="true"></d:BC_30YEAR></m:properties></content></entry>`;
const YIELDS_XML = `<?xml version="1.0"?><feed>${entry("2026-11-20", 3.6, 4.15)}${entry("2026-11-19", 3.62, 4.1)}</feed>`;

const wbRow = (code: string, date: string, value: number | null) => ({ indicator: { id: "x", value: "x" }, country: { id: code.slice(0, 2), value: code }, countryiso3code: code, date, value, unit: "", obs_status: "", decimal: 1 });
const WORLD = [{ page: 1, pages: 1, per_page: 60, total: 2, sourceid: "2", lastupdated: "2026-10-28" }, [wbRow("IND", "2024", 6.5), wbRow("IND", "2023", 8.2), wbRow("USA", "2024", 2.8)]];

const TICKERS = { "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." } };
const FACTS = {
  cik: 320193,
  entityName: "Apple Inc.",
  facts: {
    "us-gaap": {
      Assets: { units: { USD: [{ end: "2025-12-27", val: 370e9, fy: 2026, fp: "Q1", form: "10-Q", filed: "2026-01-30" }] } },
    },
  },
};
const SUBMISSIONS = {
  name: "Apple Inc.",
  sicDescription: "Electronic Computers",
  fiscalYearEnd: "0927",
  filings: {
    recent: {
      accessionNumber: ["0000320193-26-000010"],
      filingDate: ["2026-05-01"],
      form: ["10-Q"],
      primaryDocument: ["aapl-20260328.htm"],
      reportDate: ["2026-03-28"],
      primaryDocDescription: ["10-Q"],
    },
  },
};

const MARKETS = [
  { symbol: "BTCUSDT_PERP.A", exchange: "A", base_asset: "BTC", quote_asset: "USDT", is_perpetual: true },
  { symbol: "BTCUSDT.6", exchange: "6", base_asset: "BTC", quote_asset: "USDT", is_perpetual: true },
];
const EXCHANGES = [
  { name: "Binance", code: "A" },
  { name: "Bybit", code: "6" },
];
const symbolsOf = (url: string) => decodeURIComponent(url.split("symbols=")[1].split("&")[0]).split(",");

/** Answers for every panel in this file; a test overrides the ones it wants to fail. */
const defaults = (): Record<string, FakeAnswer> => ({
  "/future-markets": { body: MARKETS },
  "/exchanges": { body: EXCHANGES },
  "/open-interest": (url) => ({ body: symbolsOf(url).map((s) => ({ symbol: s, value: 1e9, update: 1_700_000_000_000 })) }),
  "/funding-rate": (url) => ({ body: symbolsOf(url).map((s) => ({ symbol: s, value: 0.01 })) }),
  "/liquidation-history": { body: [{ symbol: "BTCUSDT_PERP.A", history: [{ t: 1, l: 100, s: 50 }] }] },
  "latest-forex-news": { body: NEWS_XML },
  "api.frankfurter.dev": { body: FX },
  "cdn.jsdelivr.net": { body: { date: "2026-11-21", usd: { xau: 0.00025, xag: 0.02 } } },
  "currency-api.pages.dev": { body: { date: "2026-11-21", usd: { xau: 0.00025, xag: 0.02 } } },
  "field_tdr_date_value_month=": { body: YIELDS_XML },
  "api.stlouisfed.org": { body: { observations: [{ date: "2026-11-19", value: "4.33" }, { date: "2026-11-18", value: "4.32" }] } },
  "api.eia.gov": { body: { response: { data: [{ period: "2026-11-18", series: "RWTC", value: "71.5" }, { period: "2026-11-17", series: "RWTC", value: 70 }] } } },
  "api.worldbank.org": { body: WORLD },
  "company_tickers.json": { body: TICKERS },
  "companyfacts/CIK0000320193": { body: FACTS },
  "submissions/CIK0000320193": { body: SUBMISSIONS },
});

let server: Server | undefined;
let base = "";
let calls: { url: string }[] = [];

async function mount(overrides: Record<string, FakeAnswer> = {}) {
  // An override replaces the default under the same key, so route order stays as in defaults().
  const f = fakeFetch({ ...defaults(), ...overrides });
  calls = f.calls;
  const services = createDataServices({ fetch: f.fetch, budget: freshBudgets(), snapshots: memorySnapshots() });
  const app = express();
  app.use("/api/data", dataRouter(services));
  server = createServer(app);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/data`;
}

const get = async (path: string) => {
  const res = await fetch(`${base}${path}`);
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
};

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  for (const k of ["DISABLED_SOURCES", "COINALYZE_API_KEY", "FRED_API_KEY", "EIA_API_KEY", "SEC_USER_AGENT", "BILLING_ENABLED"]) delete process.env[k];
});

describe("GET /api/data/derivs/aggregate", () => {
  it("answers 400 for a missing or malformed coin before any upstream call", async () => {
    process.env.COINALYZE_API_KEY = "cz";
    await mount();
    for (const q of ["", "?base=", "?base=sol;drop", "?base=A", "?base=" + "X".repeat(30)]) {
      const res = await get(`/derivs/aggregate${q}`);
      expect(res.status, q).toBe(400);
      expect(res.body.error).toMatch(/coin ticker/);
    }
    expect(calls).toHaveLength(0);
  });

  it("answers 503 source_no_key without a Coinalyze key and 503 source_disabled when switched off", async () => {
    await mount();
    const noKey = await get("/derivs/aggregate?base=BTC");
    expect(noKey.status).toBe(503);
    expect(noKey.body).toMatchObject({ code: "source_no_key", source: "coinalyze" });
    process.env.COINALYZE_API_KEY = "cz";
    process.env.DISABLED_SOURCES = "coinalyze";
    const off = await get("/derivs/aggregate?base=BTC");
    expect(off.status).toBe(503);
    expect(off.body).toMatchObject({ code: "source_disabled", source: "coinalyze" });
    expect(calls).toHaveLength(0);
  });

  it("serves the envelope with the venues, the summed open interest and a browser cache lifetime (base is case-insensitive)", async () => {
    process.env.COINALYZE_API_KEY = "cz";
    await mount();
    const res = await get("/derivs/aggregate?base=btc");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/^public, max-age=\d+$/);
    expect(res.body).toMatchObject({ source: "coinalyze", stale: false, credit: { url: expect.stringMatching(/^https:\/\//) }, data: { base: "BTC", openInterestUsd: 2e9 } });
    expect(res.body.data.venues.length).toBe(2);
  });

  it("maps a failing Coinalyze to 502 with the source's own message", async () => {
    process.env.COINALYZE_API_KEY = "cz";
    await mount({ "/future-markets": { status: 500, body: "boom" } });
    const res = await get("/derivs/aggregate?base=BTC");
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/Coinalyze/);
  });
});

describe("GET /api/data/fx/news", () => {
  it("serves the headlines as an envelope", async () => {
    await mount();
    const res = await get("/fx/news");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/^public, max-age=\d+$/);
    expect(res.body).toMatchObject({ source: "myfxbook", stale: false, credit: { url: "https://www.myfxbook.com/" } });
    expect(res.body.data[0]).toMatchObject({ title: "Dollar ends flat", url: "https://www.myfxbook.com/news/dollar-ends-flat/1", summary: "Markets waited." });
  });

  it("goes dark while paid plans are live (non-commercial feed) and while switched off", async () => {
    await mount();
    process.env.BILLING_ENABLED = "true";
    const billing = await get("/fx/news");
    expect(billing.status).toBe(503);
    expect(billing.body).toMatchObject({ code: "source_disabled", source: "myfxbook" });
    delete process.env.BILLING_ENABLED;
    process.env.DISABLED_SOURCES = "myfxbook";
    expect((await get("/fx/news")).body).toMatchObject({ code: "source_disabled" });
  });

  it("maps an unreachable feed to 502 and a throttle to 503 with Retry-After", async () => {
    await mount({ "latest-forex-news": () => { throw new TypeError("fetch failed"); } });
    const down = await get("/fx/news");
    expect(down.status).toBe(502);
    expect(down.body.error).toMatch(/Myfxbook.*unreachable/);
    await new Promise<void>((r) => server!.close(() => r()));
    await mount({ "latest-forex-news": { status: 429, body: "slow", headers: { "retry-after": "30" } } });
    const slow = await get("/fx/news");
    expect(slow.status).toBe(503);
    expect(slow.body.code).toBe("upstream_throttled");
    expect(Number(slow.headers.get("retry-after"))).toBe(30);
  });
});

describe("GET /api/data/macro/*", () => {
  it("serves the FX board (keyless) with pairs and the date", async () => {
    await mount();
    const res = await get("/macro/fx");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ source: "frankfurter", data: { date: "2026-11-20" } });
    expect(res.body.data.pairs.find((p: { id: string }) => p.id === "USDJPY").value).toBe(151.5);
  });

  it("serves metals in dollars per ounce, and 502 when both mirrors fail", async () => {
    await mount();
    const res = await get("/macro/metals");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/^public, max-age=\d+$/);
    expect(res.body.data.metals.find((m: { id: string }) => m.id === "XAUUSD").value).toBe(4000);
    await new Promise<void>((r) => server!.close(() => r()));
    await mount({ "cdn.jsdelivr.net": { status: 503, body: "down" }, "currency-api.pages.dev": { status: 503, body: "down" } });
    const down = await get("/macro/metals");
    expect(down.status).toBe(502);
    expect(down.body.error).toMatch(/answered HTTP 503/);
  });

  it("serves the yield curve with the 10y-2y spread, and maps a throttle to 503 + Retry-After", async () => {
    await mount();
    const res = await get("/macro/yields");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ source: "treasury", data: { date: "2026-11-20", spread10y2y: 0.55 } });
    expect(res.body.data.tenors.find((t: { id: string }) => t.id === "US10Y").value).toBe(4.15);
    await new Promise<void>((r) => server!.close(() => r()));
    await mount({ "field_tdr_date_value_month=": { status: 429, body: "slow", headers: { "retry-after": "20" } } });
    const slow = await get("/macro/yields");
    expect(slow.status).toBe(503);
    expect(slow.body).toMatchObject({ code: "upstream_throttled" });
    expect(Number(slow.headers.get("retry-after"))).toBe(20);
  });

  it("serves FRED rates with the required notice, and 503 source_no_key without FRED_API_KEY", async () => {
    await mount();
    const noKey = await get("/macro/rates");
    expect(noKey.status).toBe(503);
    expect(noKey.body).toMatchObject({ code: "source_no_key", source: "fred" });
    process.env.FRED_API_KEY = "secret-fred-key";
    const res = await get("/macro/rates");
    expect(res.status).toBe(200);
    expect(res.body.credit.notice).toContain("not endorsed or certified by the Federal Reserve Bank of St. Louis");
    expect(res.body.data.series.map((s: { id: string }) => s.id)).toEqual(["DFF", "T10YIE"]);
    expect(res.body.data.series[0]).toMatchObject({ value: 4.33, prev: 4.32 });
    expect(JSON.stringify(res.body)).not.toContain("secret-fred-key");
  });

  it("serves EIA energy prices with a dated credit, and 503 source_no_key without EIA_API_KEY", async () => {
    await mount();
    expect((await get("/macro/energy")).body).toMatchObject({ code: "source_no_key", source: "eia" });
    process.env.EIA_API_KEY = "secret-eia-key";
    const res = await get("/macro/energy");
    expect(res.status).toBe(200);
    expect(res.body.credit.text).toMatch(/\(2026-11-18\)$/);
    expect(res.body.data.series[0]).toMatchObject({ id: "RWTC", value: 71.5, prev: 70 });
    expect(JSON.stringify(res.body)).not.toContain("secret-eia-key");
  });

  it("maps an EIA failure to 502 without echoing the request URL or key", async () => {
    process.env.EIA_API_KEY = "secret-eia-key";
    await mount({ "api.eia.gov": { status: 500, body: "boom" } });
    const res = await get("/macro/energy");
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/EIA/);
    expect(JSON.stringify(res.body)).not.toContain("secret-eia-key");
  });

  it("serves the World Bank board (keyless) with the countries and indicators", async () => {
    await mount();
    const res = await get("/macro/world");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ source: "worldbank", feed: "annual", credit: { text: "World Bank, World Development Indicators (CC BY 4.0)" } });
    expect(res.body.data.countries.map((c: { code: string }) => c.code)).toEqual(["IND", "USA", "CHN", "EMU", "JPN", "GBR"]);
    expect(res.body.data.countries[0].cells[0]).toMatchObject({ value: 6.5, year: "2024", prev: 8.2 });
  });

  it("maps a World Bank outage to 502 and a switched-off source to 503", async () => {
    await mount({ "api.worldbank.org": { status: 502, body: "<html>bad gateway</html>" } });
    const down = await get("/macro/world");
    expect(down.status).toBe(502);
    expect(down.body.error).toMatch(/World Bank/);
    process.env.DISABLED_SOURCES = "worldbank";
    const off = await get("/macro/world");
    expect(off.status).toBe(503);
    expect(off.body).toMatchObject({ code: "source_disabled", source: "worldbank" });
  });
});

describe("GET /api/data/fundamentals/:ticker", () => {
  it("answers 503 source_no_key without SEC_USER_AGENT, before any upstream call", async () => {
    await mount();
    const res = await get("/fundamentals/AAPL");
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: "source_no_key", source: "sec" });
    expect(calls).toHaveLength(0);
  });

  it("answers 404 unknown_ticker for a company that is not offered, without calling EDGAR", async () => {
    process.env.SEC_USER_AGENT = "Depthwise test ops@example.com";
    await mount();
    for (const t of ["IBM", "SPY", "%3Cscript%3E"]) {
      const res = await get(`/fundamentals/${t}`);
      expect(res.status, t).toBe(404);
      expect(res.body.code, t).toBe("unknown_ticker");
    }
    expect(calls).toHaveLength(0);
  });

  it("serves the company facts as an envelope (ticker is case-insensitive)", async () => {
    process.env.SEC_USER_AGENT = "Depthwise test ops@example.com";
    await mount();
    const res = await get("/fundamentals/aapl");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/^public, max-age=\d+$/);
    expect(res.body).toMatchObject({ source: "sec", data: { ticker: "AAPL", cik: "0000320193", name: "Apple Inc.", industry: "Electronic Computers" } });
    expect(res.body.data.metrics.find((m: { id: string }) => m.id === "assets").latest.value).toBe(370e9);
  });

  it("maps an EDGAR outage to 502 with the source's own message", async () => {
    process.env.SEC_USER_AGENT = "Depthwise test ops@example.com";
    await mount({ "companyfacts/CIK0000320193": { status: 503, body: "down" } });
    const res = await get("/fundamentals/AAPL");
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/SEC/);
  });
});
