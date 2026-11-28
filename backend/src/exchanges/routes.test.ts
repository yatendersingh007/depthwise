import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTestApp } from "../test/harness.js";

/**
 * /api/markets derivatives and aggregate routes not covered elsewhere: derivs/oi, derivs/long-short,
 * derivs/taker and aggregate/depth. Binance (and Bybit / OKX for the aggregate) are answered by a
 * stubbed global fetch; the test client still reaches the local app, and any other URL fails like an
 * unreachable host, so nothing can touch the network.
 */

const FLAG = "ENABLE_NONCOMMERCIAL_VENUES";
const savedFlag = process.env[FLAG];

type Handler = (url: URL) => Response | undefined;
let upstream: URL[] = [];

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });

function stubUpstream(handler: Handler) {
  const real = globalThis.fetch;
  upstream = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (raw.startsWith("http://127.0.0.1")) return real(input, init);
    const url = new URL(raw);
    upstream.push(url);
    const res = handler(url);
    if (res) return res;
    throw new TypeError(`fetch failed: no fake for ${raw}`);
  });
}

const callsTo = (path: string) => upstream.filter((u) => u.pathname === path);

beforeEach(() => {
  delete process.env[FLAG];
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (savedFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = savedFlag;
});

async function withApp<T>(fn: (get: (path: string) => ReturnType<ReturnType<Awaited<ReturnType<typeof startTestApp>>["client"]>["get"]>) => Promise<T>) {
  const app = await startTestApp();
  try {
    const c = app.client();
    return await fn((path) => c.get(path));
  } finally {
    await app.close();
  }
}

describe("GET /api/markets/derivs/oi", () => {
  const OI = [
    { symbol: "OIAUSDT", sumOpenInterest: "30.5", sumOpenInterestValue: "3050000", timestamp: 2000 },
    { symbol: "OIAUSDT", sumOpenInterest: "20", sumOpenInterestValue: "2000000", timestamp: 1000 },
  ];

  it("answers 400 for a missing, malformed or non-crypto symbol and for an unknown period, before any upstream call", async () => {
    stubUpstream(() => json(OI));
    await withApp(async (get) => {
      for (const q of ["", "?symbol=", "?symbol=BTC%20USDT", "?symbol=NSE:RELIANCE"]) {
        const res = await get(`/api/markets/derivs/oi${q}`);
        expect(res.status, q).toBe(400);
        expect(res.body.error, q).toBe("Invalid symbol");
      }
      const period = await get("/api/markets/derivs/oi?symbol=OIAUSDT&period=7m");
      expect(period.status).toBe(400);
      expect(period.body.error).toBe("Invalid period");
    });
    expect(upstream).toHaveLength(0);
  });

  it("serves the history oldest first with the requested period, and reads a qualified perp symbol as the same pair", async () => {
    stubUpstream((u) => (u.pathname === "/futures/data/openInterestHist" ? json(OI) : undefined));
    await withApp(async (get) => {
      const res = await get("/api/markets/derivs/oi?symbol=OIAUSDT&period=4h&limit=2");
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        { time: 1000, openInterest: 20, value: 2000000 },
        { time: 2000, openInterest: 30.5, value: 3050000 },
      ]);
      const q = callsTo("/futures/data/openInterestHist")[0].searchParams;
      expect(Object.fromEntries(q)).toMatchObject({ symbol: "OIAUSDT", period: "4h", limit: "2" });
      const qualified = await get("/api/markets/derivs/oi?symbol=BINANCE:OIAUSDT.P&period=4h&limit=2");
      expect(qualified.status).toBe(200);
      // Same pair, period and limit: served from the short memo, no second upstream call.
      expect(callsTo("/futures/data/openInterestHist")).toHaveLength(1);
    });
  });

  it("defaults to the 1h period and 200 rows, and clamps the limit to 1..500", async () => {
    stubUpstream((u) => (u.pathname === "/futures/data/openInterestHist" ? json(OI) : undefined));
    await withApp(async (get) => {
      await get("/api/markets/derivs/oi?symbol=OIBUSDT");
      await get("/api/markets/derivs/oi?symbol=OIBUSDT&limit=9999");
      await get("/api/markets/derivs/oi?symbol=OIBUSDT&limit=-5");
      const limits = callsTo("/futures/data/openInterestHist").map((u) => [u.searchParams.get("period"), u.searchParams.get("limit")]);
      expect(limits).toEqual([
        ["1h", "200"],
        ["1h", "500"],
        ["1h", "1"],
      ]);
    });
  });

  it("passes startTime and endTime only when they are plain digits", async () => {
    stubUpstream((u) => (u.pathname === "/futures/data/openInterestHist" ? json(OI) : undefined));
    await withApp(async (get) => {
      await get("/api/markets/derivs/oi?symbol=OICUSDT&startTime=1700000000000&endTime=1700003600000");
      await get("/api/markets/derivs/oi?symbol=OICUSDT&startTime=abc&endTime=-1");
      const [good, bad] = callsTo("/futures/data/openInterestHist").map((u) => u.searchParams);
      expect(good.get("startTime")).toBe("1700000000000");
      expect(good.get("endTime")).toBe("1700003600000");
      expect(bad.has("startTime")).toBe(false);
      expect(bad.has("endTime")).toBe(false);
    });
  });

  it("maps upstream failures: region block 451, venue rejection 400, outage 502 with the venue's message", async () => {
    stubUpstream((u) => {
      if (u.searchParams.get("symbol") === "OIDUSDT") return json("blocked", 451);
      if (u.searchParams.get("symbol") === "OIEUSDT") return json({ code: -1121, msg: "Invalid symbol." }, 400);
      return json("bad gateway", 500);
    });
    await withApp(async (get) => {
      const blocked = await get("/api/markets/derivs/oi?symbol=OIDUSDT");
      expect(blocked.status).toBe(451);
      expect(blocked.body).toMatchObject({ code: "region_blocked", venue: "Binance Futures" });
      const rejected = await get("/api/markets/derivs/oi?symbol=OIEUSDT");
      expect(rejected.status).toBe(400);
      expect(rejected.body).toMatchObject({ venue: "Binance Futures" });
      const down = await get("/api/markets/derivs/oi?symbol=OIFUSDT");
      expect(down.status).toBe(502);
      expect(down.body.error).toMatch(/^Binance Futures 500/);
    });
  });
});

describe("GET /api/markets/derivs/long-short", () => {
  const ACCOUNTS = [
    { symbol: "LSAUSDT", longShortRatio: "1.5", longAccount: "0.6", shortAccount: "0.4", timestamp: 2000 },
    { symbol: "LSAUSDT", longShortRatio: "1.0", longAccount: "0.5", shortAccount: "0.5", timestamp: 1000 },
  ];
  const TOP = [{ symbol: "LSAUSDT", longShortRatio: "2.0", longPosition: "0.7", shortPosition: "0.3", timestamp: 3000 }];

  it("answers 400 for a bad symbol or period", async () => {
    stubUpstream(() => json(ACCOUNTS));
    await withApp(async (get) => {
      expect((await get("/api/markets/derivs/long-short")).status).toBe(400);
      expect((await get("/api/markets/derivs/long-short?symbol=nope!")).body.error).toBe("Invalid symbol");
      expect((await get("/api/markets/derivs/long-short?symbol=LSAUSDT&period=2d")).body.error).toBe("Invalid period");
    });
    expect(upstream).toHaveLength(0);
  });

  it("serves all-accounts ratios oldest first by default and top-trader positions with kind=top", async () => {
    stubUpstream((u) => {
      if (u.pathname === "/futures/data/globalLongShortAccountRatio") return json(ACCOUNTS);
      if (u.pathname === "/futures/data/topLongShortPositionRatio") return json(TOP);
      return undefined;
    });
    await withApp(async (get) => {
      const accounts = await get("/api/markets/derivs/long-short?symbol=LSAUSDT&period=5m&limit=2");
      expect(accounts.status).toBe(200);
      expect(accounts.body).toEqual([
        { time: 1000, ratio: 1, long: 0.5, short: 0.5 },
        { time: 2000, ratio: 1.5, long: 0.6, short: 0.4 },
      ]);
      const top = await get("/api/markets/derivs/long-short?symbol=LSAUSDT&period=5m&limit=2&kind=top");
      expect(top.status).toBe(200);
      expect(top.body).toEqual([{ time: 3000, ratio: 2, long: 0.7, short: 0.3 }]);
      expect(callsTo("/futures/data/globalLongShortAccountRatio")[0].searchParams.get("period")).toBe("5m");
      expect(callsTo("/futures/data/topLongShortPositionRatio")).toHaveLength(1);
    });
  });

  it("treats an unknown kind as accounts and clamps the limit to 1..500 (default 100)", async () => {
    stubUpstream((u) => (u.pathname === "/futures/data/globalLongShortAccountRatio" ? json(ACCOUNTS) : undefined));
    await withApp(async (get) => {
      await get("/api/markets/derivs/long-short?symbol=LSBUSDT&kind=whales");
      await get("/api/markets/derivs/long-short?symbol=LSBUSDT&limit=100000");
      const limits = callsTo("/futures/data/globalLongShortAccountRatio").map((u) => u.searchParams.get("limit"));
      expect(limits).toEqual(["100", "500"]);
    });
  });

  it("maps a region block to 451 and an outage to 502", async () => {
    stubUpstream((u) => (u.searchParams.get("symbol") === "LSCUSDT" ? json("blocked", 451) : json("down", 500)));
    await withApp(async (get) => {
      expect((await get("/api/markets/derivs/long-short?symbol=LSCUSDT")).status).toBe(451);
      expect((await get("/api/markets/derivs/long-short?symbol=LSDUSDT")).status).toBe(502);
    });
  });
});

describe("GET /api/markets/derivs/taker", () => {
  const TAKER = [
    { buySellRatio: "1.2", buyVol: "120", sellVol: "100", timestamp: 2000 },
    { buySellRatio: "0.8", buyVol: "80", sellVol: "100", timestamp: 1000 },
  ];

  it("answers 400 for a bad symbol or period", async () => {
    stubUpstream(() => json(TAKER));
    await withApp(async (get) => {
      expect((await get("/api/markets/derivs/taker")).body.error).toBe("Invalid symbol");
      expect((await get("/api/markets/derivs/taker?symbol=TKAUSDT&period=1w")).body.error).toBe("Invalid period");
    });
    expect(upstream).toHaveLength(0);
  });

  it("serves taker buy and sell volume oldest first and sends period and limit upstream", async () => {
    stubUpstream((u) => (u.pathname === "/futures/data/takerlongshortRatio" ? json(TAKER) : undefined));
    await withApp(async (get) => {
      const res = await get("/api/markets/derivs/taker?symbol=TKAUSDT&period=15m&limit=2");
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        { time: 1000, ratio: 0.8, buyVolume: 80, sellVolume: 100 },
        { time: 2000, ratio: 1.2, buyVolume: 120, sellVolume: 100 },
      ]);
      expect(Object.fromEntries(callsTo("/futures/data/takerlongshortRatio")[0].searchParams)).toMatchObject({ symbol: "TKAUSDT", period: "15m", limit: "2" });
      await get("/api/markets/derivs/taker?symbol=TKBUSDT&limit=0");
      await get("/api/markets/derivs/taker?symbol=TKBUSDT&limit=501");
      const tail = callsTo("/futures/data/takerlongshortRatio").slice(1).map((u) => u.searchParams.get("limit"));
      expect(tail).toEqual(["100", "500"]);
    });
  });
});

describe("GET /api/markets/aggregate/depth", () => {
  const book = (mid: number) => ({
    bids: [[String(mid - 1), "2"], [String(mid - 2), "3"]],
    asks: [[String(mid + 1), "1"], [String(mid + 2), "4"]],
  });
  /** Binance answers; Bybit and OKX refuse this server's region, like a blocked host. */
  const handler: Handler = (u) => {
    if (u.pathname === "/api/v3/depth") return json(book(100));
    if (u.pathname === "/fapi/v1/depth") return json(book(200));
    if (/bybit|okx/.test(u.hostname)) return json("restricted", 451);
    return undefined;
  };

  it("is not mounted without the non-commercial venues flag", async () => {
    stubUpstream(handler);
    await withApp(async (get) => {
      expect((await get("/api/markets/aggregate/depth?base=BTC")).status).toBe(404);
    });
  });

  describe("with the flag on", () => {
    beforeEach(() => {
      process.env[FLAG] = "1";
    });

    it("answers 400 for a missing or malformed base, quote or market, before any upstream call", async () => {
      stubUpstream(handler);
      await withApp(async (get) => {
        for (const q of ["", "?base=", "?base=btc!", `?base=${"A".repeat(13)}`, "?base=BTC&quote=us dt", "?base=BTC&market=options", "?base=BTC&market=futures"]) {
          const res = await get(`/api/markets/aggregate/depth${q}`);
          expect(res.status, q).toBe(400);
          expect(res.body.error, q).toBe("Invalid base, quote or market");
        }
        // base is case-insensitive.
        expect((await get("/api/markets/aggregate/depth?base=dpa")).status).toBe(200);
      });
      expect(callsTo("/api/v3/depth").length).toBeGreaterThan(0);
    });

    it("merges the venues that answer and lists the ones that do not as failed sources with the region flag", async () => {
      stubUpstream(handler);
      await withApp(async (get) => {
        const res = await get("/api/markets/aggregate/depth?base=DPB&levels=2&step=1");
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ base: "DPB", quote: "USDT", market: "spot", step: 1, bestBid: 99, bestAsk: 101 });
        expect(res.body.bids).toEqual([
          { price: 99, qty: 2, venues: { binance: 2 } },
          { price: 98, qty: 3, venues: { binance: 3 } },
        ]);
        expect(res.body.asks.map((l: { price: number }) => l.price)).toEqual([101, 102]);
        const bySource = Object.fromEntries(res.body.sources.map((s: { exchange: string }) => [s.exchange, s]));
        expect(bySource.binance).toMatchObject({ ok: true, bestBid: 99, bestAsk: 101 });
        expect(bySource.bybit).toMatchObject({ ok: false, error: { regionBlocked: true } });
        expect(bySource.okx).toMatchObject({ ok: false, error: { regionBlocked: true } });
        expect(callsTo("/api/v3/depth")[0].searchParams.get("symbol")).toBe("DPBUSDT");
      });
    });

    it("reads the perpetual books for market=perp and clamps levels to 1..100 (default 20)", async () => {
      stubUpstream(handler);
      await withApp(async (get) => {
        const perp = await get("/api/markets/aggregate/depth?base=DPC&market=perp&step=1");
        expect(perp.status).toBe(200);
        expect(perp.body).toMatchObject({ market: "perp", bestBid: 199, bestAsk: 201 });
        expect(callsTo("/fapi/v1/depth")).toHaveLength(1);
        const wide = await get("/api/markets/aggregate/depth?base=DPD&levels=100000&step=1");
        expect(wide.body.bids.length).toBeLessThanOrEqual(100);
        const none = await get("/api/markets/aggregate/depth?base=DPE&levels=-4&step=1");
        expect(none.body.bids).toHaveLength(1);
      });
    });

    it("lists every venue as failed (still 200) when none answers", async () => {
      stubUpstream((u) => (/depth/.test(u.pathname) || /bybit|okx/.test(u.hostname) ? json("blocked", 451) : undefined));
      await withApp(async (get) => {
        const res = await get("/api/markets/aggregate/depth?base=DPF");
        expect(res.status).toBe(200);
        expect(res.body.bids).toEqual([]);
        expect(res.body.bestBid).toBeNull();
        expect(res.body.sources.every((s: { ok: boolean }) => s.ok === false)).toBe(true);
      });
    });
  });
});

// Keep this last: a 429 opens the shared "Binance Futures" breaker for its Retry-After (at least a
// second), and every later futures call in this file would fail fast with a 503.
describe("GET /api/markets/derivs/taker throttling", () => {
  it("maps a throttled venue to 503 with Retry-After and a failing one to 502", async () => {
    stubUpstream((u) => (u.searchParams.get("symbol") === "TKCUSDT" ? json("down", 500) : json("slow", 429, { "retry-after": "1" })));
    await withApp(async (get) => {
      expect((await get("/api/markets/derivs/taker?symbol=TKCUSDT")).status).toBe(502);
      const slow = await get("/api/markets/derivs/taker?symbol=TKDUSDT");
      expect(slow.status).toBe(503);
      expect(slow.body.code).toBe("upstream_throttled");
      expect(Number(slow.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    });
  });
});
