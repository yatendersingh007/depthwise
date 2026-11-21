import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDepth, getKlines, getTickers, getTrades, toLevels } from "./rest.js";

const MINUTE = 60_000;
const FIRST_OPEN = 1_700_000_000_000;

/**
 * A fake /api/v3/klines with `total` one-minute candles from FIRST_OPEN, honoring
 * limit / startTime / endTime the way Binance does (startTime → oldest first from it,
 * otherwise the latest candles up to endTime).
 */
function fakeExchange(total: number) {
  const opens = Array.from({ length: total }, (_, i) => FIRST_OPEN + i * MINUTE);
  const urls: URL[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.pathname !== "/api/v3/klines") return new Response("not found", { status: 404 });
    const limit = Number(url.searchParams.get("limit"));
    const start = url.searchParams.get("startTime");
    const end = url.searchParams.get("endTime");
    let rows = opens.filter((t) => (start == null || t >= +start) && (end == null || t <= +end));
    rows = start != null ? rows.slice(0, limit) : rows.slice(-limit);
    const raw = rows.map((t, i) => [t, "1.5", "2.5", "0.5", `${1 + i / 1000}`, "10", t + MINUTE - 1, "0", 0, "0", "0", "0"]);
    return Response.json(raw);
  });
  return { fetchMock, urls };
}

afterEach(() => vi.unstubAllGlobals());

describe("getKlines", () => {
  it("normalizes raw rows to numeric candles with times in seconds", async () => {
    const { fetchMock } = fakeExchange(3);
    vi.stubGlobal("fetch", fetchMock);
    const candles = await getKlines("BTCUSDT", "1m", { limit: 3 });
    expect(candles[0]).toEqual({ time: FIRST_OPEN / 1000, open: 1.5, high: 2.5, low: 0.5, close: 1, volume: 10 });
    expect(candles.map((c) => c.time)).toEqual([0, 1, 2].map((i) => (FIRST_OPEN + i * MINUTE) / 1000));
  });

  it("pages backwards 1000 at a time for the latest candles", async () => {
    const { fetchMock, urls } = fakeExchange(5000);
    vi.stubGlobal("fetch", fetchMock);
    const candles = await getKlines("BTCUSDT", "1m", { limit: 2500 });
    expect(urls.map((u) => u.searchParams.get("limit"))).toEqual(["1000", "1000", "500"]);
    expect(urls[0].searchParams.get("endTime")).toBeNull();
    expect(Number(urls[1].searchParams.get("endTime"))).toBe(FIRST_OPEN + 4000 * MINUTE - 1);
    expect(candles).toHaveLength(2500);
    expect(candles[candles.length - 1].time).toBe((FIRST_OPEN + 4999 * MINUTE) / 1000);
    expect(candles.every((c, i) => i === 0 || c.time - candles[i - 1].time === 60)).toBe(true);
  });

  it("stops at the start of the symbol's history", async () => {
    const { fetchMock, urls } = fakeExchange(1200);
    vi.stubGlobal("fetch", fetchMock);
    const candles = await getKlines("BTCUSDT", "1m", { limit: 5000 });
    expect(candles).toHaveLength(1200);
    expect(urls).toHaveLength(2);
    expect(candles[0].time).toBe(FIRST_OPEN / 1000);
  });

  it("pages forwards from startTime up to endTime", async () => {
    const { fetchMock, urls } = fakeExchange(5000);
    vi.stubGlobal("fetch", fetchMock);
    const startTime = FIRST_OPEN + 100 * MINUTE;
    const endTime = FIRST_OPEN + 1599 * MINUTE;
    const candles = await getKlines("BTCUSDT", "1m", { limit: 5000, startTime, endTime });
    expect(candles).toHaveLength(1500);
    expect(candles[0].time).toBe(startTime / 1000);
    expect(candles[candles.length - 1].time).toBe(endTime / 1000);
    expect(Number(urls[1].searchParams.get("startTime"))).toBe(FIRST_OPEN + 1099 * MINUTE + 1);
    expect(urls.every((u) => u.searchParams.get("endTime") === String(endTime))).toBe(true);
  });

  it("surfaces upstream errors with the status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"code":-1121,"msg":"Invalid symbol."}', { status: 400 })));
    await expect(getKlines("NOPEUSDT", "1h", { limit: 10 })).rejects.toThrow(/Binance 400/);
  });
});

describe("other normalizers", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const path = new URL(String(input)).pathname;
        if (path === "/api/v3/aggTrades") return Response.json([{ a: 7, p: "100.5", q: "0.25", T: 1234, m: true }]);
        if (path === "/api/v3/depth") return Response.json({ bids: [["100", "2"]], asks: [["101", "3"]] });
        return Response.json([
          { symbol: "BTCUSDT", lastPrice: "110", openPrice: "100", highPrice: "120", lowPrice: "90", priceChangePercent: "10", quoteVolume: "5e6" },
        ]);
      }),
    );
  });

  it("maps aggregate trades", async () => {
    expect(await getTrades("BTCUSDT", 1)).toEqual([{ id: 7, price: 100.5, qty: 0.25, time: 1234, sell: true }]);
  });

  it("maps depth levels to numbers", async () => {
    expect(await getDepth("BTCUSDT", 5)).toEqual({ bids: [[100, 2]], asks: [[101, 3]] });
    expect(toLevels([["0.1", "5"]])).toEqual([[0.1, 5]]);
  });

  it("maps 24h tickers and skips the request for an empty list", async () => {
    expect(await getTickers([])).toEqual([]);
    expect(await getTickers(["BTCUSDT"])).toEqual([
      { symbol: "BTCUSDT", price: 110, open: 100, high: 120, low: 90, changePct: 10, quoteVolume: 5e6 },
    ]);
  });
});
