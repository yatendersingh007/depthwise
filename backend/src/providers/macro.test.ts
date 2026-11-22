import { afterEach, describe, expect, it } from "vitest";
import { fakeFetch, freshBudgets } from "./data/fakeFetch.js";
import { EiaProvider, eiaUrl, parseEnergy } from "./eia/index.js";
import { FrankfurterProvider, parseFx } from "./frankfurter/index.js";
import { FRED, FRED_NOTICE, FRED_SERIES, FredProvider, isCopyrighted, parseObservations } from "./fred/index.js";
import { MetalsProvider, parseMetals } from "./metals/index.js";
import { parseCurveXml, TreasuryProvider, yieldBoard } from "./treasury/index.js";

afterEach(() => {
  delete process.env.FRED_API_KEY;
  delete process.env.EIA_API_KEY;
  delete process.env.DISABLED_SOURCES;
});

const NOW = Date.parse("2026-11-21T12:00:00Z");

describe("Frankfurter FX", () => {
  const BODY = {
    amount: 1,
    base: "USD",
    start_date: "2026-11-11",
    end_date: "2026-11-20",
    rates: {
      "2026-11-19": { EUR: 0.8, JPY: 150, GBP: 0.75, INR: 88, CHF: 0.88, AUD: 1.5, CAD: 1.4, CNY: 7.1 },
      "2026-11-20": { EUR: 0.78125, JPY: 151.5, GBP: 0.75, INR: 88.2, CHF: 0.88, AUD: 1.5, CAD: 1.4, CNY: 7.1 },
    },
  };

  it("quotes pairs the way traders do and computes the daily change", () => {
    const fx = parseFx(BODY);
    expect(fx.date).toBe("2026-11-20");
    const eur = fx.pairs.find((p) => p.id === "EURUSD")!;
    expect(eur.value).toBeCloseTo(1.28, 10);
    expect(eur.prev).toBeCloseTo(1.25, 10);
    expect(eur.changePct).toBeCloseTo(2.4, 6);
    expect(fx.pairs.find((p) => p.id === "USDJPY")!.value).toBe(151.5);
  });

  it("is keyless and on by default; one call per hour", async () => {
    const f = fakeFetch({ "api.frankfurter.dev": { body: BODY } });
    const p = new FrankfurterProvider({ fetch: f.fetch, now: () => NOW, budget: freshBudgets() });
    const got = await p.board();
    expect(got.asOf).toBe(Date.parse("2026-11-20T00:00:00Z"));
    await p.board();
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toContain("/2026-11-11..?base=USD&symbols=EUR,JPY");
  });

  it("refuses a body in another base", () => {
    expect(() => parseFx({ base: "EUR", rates: {} })).toThrow();
  });
});

describe("Metals (fawazahmed0)", () => {
  it("turns ounces-per-dollar into dollars per ounce", () => {
    const b = parseMetals({ date: "2026-11-21", usd: { xau: 0.00025, xag: 0.02 } }, { usd: { xau: 0.0002 } });
    const gold = b.metals.find((m) => m.id === "XAUUSD")!;
    expect(gold.value).toBe(4000);
    expect(gold.prev).toBe(5000);
    expect(b.metals.find((m) => m.id === "XAGUSD")!.value).toBe(50);
    expect(b.metals.find((m) => m.id === "XPTUSD")!.value).toBeNull();
  });

  it("falls back to the second mirror", async () => {
    const f = fakeFetch({
      "cdn.jsdelivr.net": { status: 503, body: "down" },
      "latest.currency-api.pages.dev": { body: { date: "2026-11-21", usd: { xau: 0.00025 } } },
      "2026-11-20.currency-api.pages.dev": { body: { date: "2026-11-20", usd: { xau: 0.00026 } } },
    });
    const got = await new MetalsProvider({ fetch: f.fetch, budget: freshBudgets() }).board();
    expect(got.data.metals[0].value).toBe(4000);
    expect(got.data.metals[0].prev).toBeCloseTo(1 / 0.00026, 6);
  });
});

describe("Treasury yields", () => {
  const entry = (date: string, two: number, ten: number) =>
    `<entry><content type="application/xml"><m:properties><d:Id m:type="Edm.Int32">1</d:Id><d:NEW_DATE m:type="Edm.DateTime">${date}T00:00:00</d:NEW_DATE><d:BC_3MONTH m:type="Edm.Double">4.1</d:BC_3MONTH><d:BC_2YEAR m:type="Edm.Double">${two}</d:BC_2YEAR><d:BC_5YEAR m:type="Edm.Double">3.9</d:BC_5YEAR><d:BC_10YEAR m:type="Edm.Double">${ten}</d:BC_10YEAR><d:BC_30YEAR m:type="Edm.Double" m:null="true"></d:BC_30YEAR></m:properties></content></entry>`;
  const XML = `<?xml version="1.0"?><feed>${entry("2026-11-20", 3.6, 4.15)}${entry("2026-11-19", 3.62, 4.1)}</feed>`;

  it("parses the XML feed into tenors, changes and the 10y-2y spread", () => {
    const rows = parseCurveXml(XML);
    expect(rows.map((r) => r.date)).toEqual(["2026-11-19", "2026-11-20"]);
    const b = yieldBoard(rows);
    expect(b.date).toBe("2026-11-20");
    expect(b.spread10y2y).toBe(0.55);
    const ten = b.tenors.find((x) => x.id === "US10Y")!;
    expect(ten.value).toBe(4.15);
    expect(ten.change).toBeCloseTo(0.05, 10);
    expect(b.tenors.find((x) => x.id === "US30Y")!.value).toBeNull();
  });

  it("reads the previous month too when this month has under two days", async () => {
    const early = Date.parse("2026-12-01T12:00:00Z");
    const f = fakeFetch({
      "field_tdr_date_value_month=202612": { body: `<feed>${entry("2026-12-01", 3.5, 4.2)}</feed>` },
      "field_tdr_date_value_month=202611": { body: XML },
    });
    const got = await new TreasuryProvider({ fetch: f.fetch, now: () => early, budget: freshBudgets() }).curve();
    expect(f.calls).toHaveLength(2);
    expect(got.data.date).toBe("2026-12-01");
    expect(got.data.tenors.find((x) => x.id === "US10Y")!.prev).toBe(4.15);
  });
});

describe("FRED", () => {
  it("skips FRED's '.' gaps and carries the required notice", () => {
    const v = parseObservations("DFF", "Fed funds", { observations: [{ date: "2026-11-20", value: "." }, { date: "2026-11-19", value: "4.33" }, { date: "2026-11-18", value: "4.32" }] });
    expect(v).toMatchObject({ value: 4.33, prev: 4.32, date: "2026-11-19" });
    expect(FRED.credit.notice).toBe(FRED_NOTICE);
    expect(FRED_NOTICE).toContain("not endorsed or certified by the Federal Reserve Bank of St. Louis");
  });

  it("is off without FRED_API_KEY and passes the key only in the query", async () => {
    const f = fakeFetch({ "api.stlouisfed.org": { body: { observations: [{ date: "2026-11-19", value: "4.33" }] } } });
    const p = new FredProvider({ fetch: f.fetch, budget: freshBudgets() });
    await expect(p.board()).rejects.toMatchObject({ code: "source_no_key" });
    process.env.FRED_API_KEY = "fk";
    const got = await p.board();
    expect(got.data.series.map((s) => s.id)).toEqual(["DFF", "T10YIE"]);
    expect(f.calls.every((c) => c.url.includes("api_key=fk"))).toBe(true);
  });

  it("never shows a series FRED marks as copyrighted", async () => {
    process.env.FRED_API_KEY = "fk";
    expect(FRED_SERIES.some((s) => s.id === "SOFR")).toBe(false);
    expect(isCopyrighted({ seriess: [{ notes: "Copyright, 2016, Federal Reserve Bank of New York. Reprinted with permission." }] })).toBe(true);
    expect(isCopyrighted({ seriess: [{ notes: "Averages of daily figures." }] })).toBe(false);
    const f = fakeFetch({
      "fred/series?series_id=T10YIE": { body: { seriess: [{ id: "T10YIE", notes: "Copyright, someone else" }] } },
      "api.stlouisfed.org": { body: { observations: [{ date: "2026-11-19", value: "4.33" }] } },
    });
    const got = await new FredProvider({ fetch: f.fetch, budget: freshBudgets() }).board();
    expect(got.data.series.map((s) => s.id)).toEqual(["DFF"]);
  });
});

describe("EIA", () => {
  it("builds the v2 spot-price query and picks latest and previous per series", () => {
    expect(decodeURIComponent(eiaUrl("ek"))).toContain("facets[series][]=RWTC");
    const b = parseEnergy({
      response: {
        data: [
          { period: "2026-11-17", series: "RWTC", value: 70 },
          { period: "2026-11-18", series: "RWTC", value: "71.5" },
          { period: "2026-11-18", series: "RBRTE", value: 75 },
        ],
      },
    });
    expect(b.date).toBe("2026-11-18");
    expect(b.series[0]).toMatchObject({ id: "RWTC", value: 71.5, prev: 70, unit: "USD/bbl" });
    expect(b.series[1]).toMatchObject({ id: "RBRTE", value: 75, prev: null });
  });

  it("is off without EIA_API_KEY and stale-serves when EIA fails later", async () => {
    let t = NOW;
    let down = false;
    const f = fakeFetch({ "api.eia.gov": () => (down ? { status: 500, body: "x" } : { body: { response: { data: [{ period: "2026-11-18", series: "RWTC", value: 71 }] } } }) });
    const p = new EiaProvider({ fetch: f.fetch, now: () => t, budget: freshBudgets(() => t) });
    await expect(p.board()).rejects.toMatchObject({ code: "source_no_key" });
    process.env.EIA_API_KEY = "ek";
    await p.board();
    down = true;
    t += 4 * 3600_000;
    const stale = await p.board();
    expect(stale.stale).toBe(true);
    expect(stale.data.series[0].value).toBe(71);
  });
});
