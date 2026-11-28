import { afterEach, describe, expect, it, vi } from "vitest";
import { INTERVALS } from "../config.js";
import { startTestApp } from "../test/harness.js";

/**
 * /api/orderflow/delta (per-candle taker buy and sell volume) plus the request validation of the
 * heatmap and footprint routes. Binance spot klines are answered by a stubbed global fetch; the test
 * client still reaches the local app and any other URL fails like an unreachable host.
 */

let upstream: URL[] = [];

const json = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

function stubUpstream(handler: (url: URL) => Response | undefined) {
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

afterEach(() => vi.unstubAllGlobals());

/** [openTime, o, h, l, c, volume, closeTime, quoteVolume, trades, takerBuyBase, takerBuyQuote, ignore] */
const kline = (t: number, volume: number, takerBuy: number) => [t, "1", "2", "0.5", "1.5", String(volume), t + 59_999, "10", 5, String(takerBuy), "5", "0"];

const klineCalls = () => upstream.filter((u) => u.pathname === "/api/v3/klines");

async function withApp<T>(fn: (get: (path: string) => Promise<{ status: number; headers: Headers; body: any }>) => Promise<T>) {
  const app = await startTestApp();
  try {
    const c = app.client();
    return await fn((path) => c.get(path));
  } finally {
    await app.close();
  }
}

describe("GET /api/orderflow/delta", () => {
  it("answers 400 for a missing or malformed symbol, an unknown interval and limits outside 1..5000, before any upstream call", async () => {
    stubUpstream(() => json([]));
    await withApp(async (get) => {
      const bad = [
        "",
        "?symbol=BTCUSDT",
        "?interval=1m",
        "?symbol=BTC-USDT&interval=1m",
        "?symbol=B&interval=1m",
        "?symbol=BTCUSDT&interval=7m",
        "?symbol=BTCUSDT&interval=1m&limit=0",
        "?symbol=BTCUSDT&interval=1m&limit=5001",
        "?symbol=BTCUSDT&interval=1m&limit=abc",
        "?symbol=BTCUSDT&interval=1m&limit=2.5",
        "?symbol=BTCUSDT&interval=1m&startTime=-1",
        "?symbol=BTCUSDT&interval=1m&startTime=abc",
        "?symbol=BTCUSDT&interval=1m&endTime=1e16",
      ];
      for (const q of bad) {
        const res = await get(`/api/orderflow/delta${q}`);
        expect(res.status, q).toBe(400);
        expect(res.body.issues, q).toBeInstanceOf(Array);
        expect(typeof res.body.error, q).toBe("string");
      }
    });
    expect(upstream).toHaveLength(0);
  });

  it("accepts every supported interval", async () => {
    stubUpstream((u) => (u.pathname === "/api/v3/klines" ? json([]) : undefined));
    await withApp(async (get) => {
      for (const interval of INTERVALS) {
        const res = await get(`/api/orderflow/delta?symbol=BTCUSDT&interval=${interval}&limit=1`);
        expect(res.status, interval).toBe(200);
      }
    });
    expect(klineCalls().map((u) => u.searchParams.get("interval"))).toEqual([...INTERVALS]);
  });

  it("turns klines into taker buy and sell volume per candle (sell = volume - buy), keeping Binance's order", async () => {
    stubUpstream((u) => (u.pathname === "/api/v3/klines" ? json([kline(1_700_000_000_000, 10, 6), kline(1_700_000_060_000, 8, 8), kline(1_700_000_120_000, 5, 6)]) : undefined));
    await withApp(async (get) => {
      const res = await get("/api/orderflow/delta?symbol=btcusdt&interval=1m&limit=3");
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        { t: 1_700_000_000, b: 6, s: 4 },
        { t: 1_700_000_060, b: 8, s: 0 },
        // A buy volume above the total (a rounding quirk) never gives a negative sell volume.
        { t: 1_700_000_120, b: 6, s: 0 },
      ]);
    });
    const q = klineCalls()[0].searchParams;
    expect(Object.fromEntries(q)).toMatchObject({ symbol: "BTCUSDT", interval: "1m", limit: "3" });
  });

  it("defaults the limit to 500 and passes startTime and endTime upstream", async () => {
    stubUpstream((u) => (u.pathname === "/api/v3/klines" ? json([kline(1_700_000_000_000, 1, 1)]) : undefined));
    await withApp(async (get) => {
      expect((await get("/api/orderflow/delta?symbol=ETHUSDT&interval=5m")).status).toBe(200);
      expect((await get("/api/orderflow/delta?symbol=ETHUSDT&interval=5m&limit=5000&startTime=1700000000000&endTime=1700003600000")).status).toBe(200);
    });
    const [plain, ranged] = klineCalls().map((u) => u.searchParams);
    expect(plain.get("limit")).toBe("500");
    expect(plain.has("startTime")).toBe(false);
    expect(ranged.get("startTime")).toBe("1700000000000");
    expect(ranged.get("endTime")).toBe("1700003600000");
    // Binance caps one page at 1000 rows: a larger limit is requested in pages.
    expect(ranged.get("limit")).toBe("1000");
  });

  it("answers an empty list for a symbol without candles in the range", async () => {
    stubUpstream((u) => (u.pathname === "/api/v3/klines" ? json([]) : undefined));
    await withApp(async (get) => {
      const res = await get("/api/orderflow/delta?symbol=BTCUSDT&interval=1d&startTime=1&endTime=2");
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });
  });

  it("maps upstream failures: region block 451, a symbol Binance rejects 400, an outage 502, an unreachable host 502", async () => {
    stubUpstream((u) => {
      const symbol = u.searchParams.get("symbol");
      if (symbol === "BLOCKUSDT") return json("blocked", 451);
      if (symbol === "NOPEUSDT") return json({ code: -1121, msg: "Invalid symbol." }, 400);
      if (symbol === "DOWNUSDT") return json("bad gateway", 500);
      return undefined;
    });
    await withApp(async (get) => {
      const blocked = await get("/api/orderflow/delta?symbol=BLOCKUSDT&interval=1m");
      expect(blocked.status).toBe(451);
      expect(blocked.body).toMatchObject({ code: "region_blocked", venue: "Binance" });
      const rejected = await get("/api/orderflow/delta?symbol=NOPEUSDT&interval=1m");
      expect(rejected.status).toBe(400);
      expect(rejected.body).toMatchObject({ venue: "Binance" });
      const down = await get("/api/orderflow/delta?symbol=DOWNUSDT&interval=1m");
      expect(down.status).toBe(502);
      expect(down.body.error).toMatch(/^Binance 500/);
      const unreachable = await get("/api/orderflow/delta?symbol=GONEUSDT&interval=1m");
      expect(unreachable.status).toBe(502);
      expect(unreachable.body.error).toBe("Binance is unreachable");
    });
  });

  it("is refused with venue_disabled while Binance is switched off", async () => {
    stubUpstream(() => json([]));
    process.env.DISABLED_SOURCES = "binance";
    try {
      await withApp(async (get) => {
        const res = await get("/api/orderflow/delta?symbol=BTCUSDT&interval=1m");
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("venue_disabled");
      });
    } finally {
      delete process.env.DISABLED_SOURCES;
    }
    expect(upstream).toHaveLength(0);
  });
});

describe("GET /api/orderflow/heatmap and /footprint request validation", () => {
  it("answers 400 for a missing or malformed symbol or since, without an upstream call", async () => {
    stubUpstream(() => json([]));
    await withApp(async (get) => {
      for (const route of ["heatmap", "footprint"]) {
        for (const q of ["", "?symbol=", "?symbol=BTC-USDT", "?symbol=BTCUSDT&since=abc", "?symbol=BTCUSDT&since=-5"]) {
          const res = await get(`/api/orderflow/${route}${q}`);
          expect(res.status, `${route}${q}`).toBe(400);
          expect(res.body.issues, `${route}${q}`).toBeInstanceOf(Array);
        }
      }
    });
    expect(upstream).toHaveLength(0);
  });
});
