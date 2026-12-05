import { afterEach, describe, expect, it } from "vitest";
import { fakeFetch, freshBudgets } from "../data/fakeFetch.js";
import { extractMetric, isOfferedTicker, METRICS, normalizeTicker, recentFilings, SEC_TICKERS, SecProvider, UnknownTickerError } from "./index.js";

const TICKERS = { "0": { cik_str: 320193, ticker: "AAPL", title: "Apple Inc." }, "1": { cik_str: 1067983, ticker: "BRK-B", title: "Berkshire" } };

const FACTS = {
  cik: 320193,
  entityName: "Apple Inc.",
  facts: {
    "us-gaap": {
      RevenueFromContractWithCustomerExcludingAssessedTax: {
        units: {
          USD: [
            { start: "2024-09-29", end: "2025-09-27", val: 400e9, fy: 2025, fp: "FY", form: "10-K", filed: "2025-10-31" },
            { start: "2023-10-01", end: "2024-09-28", val: 390e9, fy: 2024, fp: "FY", form: "10-K", filed: "2024-11-01" },
            { start: "2025-06-29", end: "2025-09-27", val: 100e9, fy: 2025, fp: "FY", form: "10-K", filed: "2025-10-31" },
            { start: "2025-09-28", end: "2025-12-27", val: 130e9, fy: 2026, fp: "Q1", form: "10-Q", filed: "2026-01-30" },
            { start: "2025-09-28", end: "2026-03-28", val: 225e9, fy: 2026, fp: "Q2", form: "10-Q", filed: "2026-05-01" },
          ],
        },
      },
      Assets: {
        units: {
          USD: [
            { end: "2025-09-27", val: 360e9, fy: 2025, fp: "FY", form: "10-K", filed: "2025-10-31" },
            { end: "2025-12-27", val: 370e9, fy: 2026, fp: "Q1", form: "10-Q", filed: "2026-01-30" },
          ],
        },
      },
      EarningsPerShareDiluted: { units: { "USD/shares": [{ start: "2024-09-29", end: "2025-09-27", val: 7.1, fy: 2025, fp: "FY", form: "10-K", filed: "2025-10-31" }] } },
    },
  },
};

const SUBMISSIONS = {
  name: "Apple Inc.",
  sicDescription: "Electronic Computers",
  fiscalYearEnd: "0927",
  filings: {
    recent: {
      accessionNumber: ["0000320193-26-000010", "0000320193-26-000009", "0000320193-26-000008"],
      filingDate: ["2026-05-01", "2026-04-20", "2026-01-30"],
      form: ["10-Q", "4", "8-K"],
      primaryDocument: ["aapl-20260328.htm", "xslF345X05/wk-form4.xml", "aapl-8k.htm"],
      reportDate: ["2026-03-28", "", ""],
      primaryDocDescription: ["10-Q", "", "8-K"],
    },
  },
};

afterEach(() => delete process.env.SEC_USER_AGENT);

describe("SEC EDGAR parsing", () => {
  it("normalizes share-class tickers", () => {
    expect(normalizeTicker("brk.b")).toBe("BRK-B");
    expect(normalizeTicker("<script>")).toBeNull();
  });

  it("takes the latest full year and the latest single quarter for flows", () => {
    const rev = extractMetric(FACTS, METRICS.find((m) => m.id === "revenue")!);
    expect(rev.annual).toMatchObject({ value: 400e9, end: "2025-09-27", form: "10-K" });
    // The six-month year-to-date figure is not a quarter.
    expect(rev.latest).toMatchObject({ value: 130e9, fiscalPeriod: "Q1" });
  });

  it("takes the latest reported value for balance-sheet items, and per-share units", () => {
    expect(extractMetric(FACTS, METRICS.find((m) => m.id === "assets")!).latest?.value).toBe(370e9);
    expect(extractMetric(FACTS, METRICS.find((m) => m.id === "eps")!).annual?.value).toBe(7.1);
    expect(extractMetric(FACTS, METRICS.find((m) => m.id === "cash")!)).toMatchObject({ annual: null, latest: null });
  });

  it("lists recent reports with archive links and skips insider forms", () => {
    const f = recentFilings(320193, SUBMISSIONS);
    expect(f.map((x) => x.form)).toEqual(["10-Q", "8-K"]);
    expect(f[0].url).toBe("https://www.sec.gov/Archives/edgar/data/320193/000032019326000010/aapl-20260328.htm");
  });
});

describe("SecProvider", () => {
  const routes = () =>
    fakeFetch({
      "company_tickers.json": { body: TICKERS },
      "companyfacts/CIK0000320193": { body: FACTS },
      "submissions/CIK0000320193": { body: SUBMISSIONS },
    });

  it("needs SEC_USER_AGENT and sends it on every call", async () => {
    const f = routes();
    const p = new SecProvider({ fetch: f.fetch, budget: freshBudgets() });
    await expect(p.fundamentals("AAPL")).rejects.toMatchObject({ code: "source_no_key" });
    process.env.SEC_USER_AGENT = "Depthbeam test ops@example.com";
    const got = await p.fundamentals("aapl");
    expect(got.data).toMatchObject({ ticker: "AAPL", cik: "0000320193", name: "Apple Inc.", industry: "Electronic Computers" });
    expect(got.asOf).toBe(Date.parse("2026-05-01T00:00:00Z"));
    expect(f.calls.every((c) => c.headers["user-agent"] === "Depthbeam test ops@example.com")).toBe(true);
  });

  it("answers UnknownTickerError for funds and unknown tickers", async () => {
    process.env.SEC_USER_AGENT = "x y@example.com";
    const p = new SecProvider({ fetch: routes().fetch, budget: freshBudgets() });
    await expect(p.fundamentals("SPY")).rejects.toBeInstanceOf(UnknownTickerError);
  });

  it("only fetches the listed US companies, so nobody can walk EDGAR through us", async () => {
    process.env.SEC_USER_AGENT = "x y@example.com";
    const f = routes();
    const p = new SecProvider({ fetch: f.fetch, budget: freshBudgets() });
    await expect(p.fundamentals("IBM")).rejects.toMatchObject({ code: "unknown_ticker" });
    expect(f.calls).toHaveLength(0);
    expect(isOfferedTicker("aapl")).toBe(true);
    expect([...SEC_TICKERS]).toEqual(["NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "AMD", "PLTR"]);
  });

  describe("when the company facts call fails", () => {
    const setup = (facts: () => { status?: number; body: unknown }) => {
      process.env.SEC_USER_AGENT = "x y@example.com";
      const clock = { t: Date.parse("2026-11-29T00:00:00Z") };
      const f = fakeFetch({
        "company_tickers.json": { body: TICKERS },
        "companyfacts/CIK0000320193": facts,
        "submissions/CIK0000320193": { body: SUBMISSIONS },
      });
      const p = new SecProvider({ fetch: f.fetch, now: () => clock.t, budget: freshBudgets(() => clock.t) });
      const factCalls = () => f.calls.filter((c) => c.url.includes("companyfacts")).length;
      return { p, clock, factCalls };
    };

    it("does not turn a 5xx into empty figures: it fails, retries after a minute, then recovers", async () => {
      let down = true;
      const { p, clock, factCalls } = setup(() => (down ? { status: 503, body: "x" } : { body: FACTS }));
      await expect(p.fundamentals("AAPL")).rejects.toMatchObject({ status: 502 });
      const after = factCalls();
      await expect(p.fundamentals("AAPL")).rejects.toMatchObject({ status: 502 });
      expect(factCalls()).toBe(after);
      down = false;
      clock.t += 61_000;
      const got = await p.fundamentals("AAPL");
      expect(got.data.metrics.find((m) => m.id === "revenue")!.annual).not.toBeNull();
      expect(got.stale).toBe(false);
    });

    it("reports a throttle as 503", async () => {
      const { p } = setup(() => ({ status: 429, body: "slow down" }));
      await expect(p.fundamentals("AAPL")).rejects.toMatchObject({ status: 503 });
    });

    it("answers empty figures, with the name from the filings list, when the SEC has no facts (404)", async () => {
      const { p } = setup(() => ({ status: 404, body: "not found" }));
      const got = await p.fundamentals("AAPL");
      expect(got.data.name).toBe("Apple Inc.");
      expect(got.data.metrics.every((m) => m.annual === null && m.latest === null)).toBe(true);
    });
  });
});
