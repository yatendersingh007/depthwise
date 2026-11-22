import { afterEach, describe, expect, it, vi } from "vitest";
import { breakerFor } from "../exchanges/breaker.js";
import { getJson, UpstreamError } from "../exchanges/http.js";
import { WeightBudget } from "./budget.js";
import { binanceFetcher } from "./upstream.js";

afterEach(() => vi.unstubAllGlobals());

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("screener upstream (data-arch-1)", () => {
  // Runs first: the next test leaves the shared Binance breaker open.
  it("surfaces a bad symbol as status 400", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(400, '{"code":-1121,"msg":"Invalid symbol."}')));
    const fetchJson = binanceFetcher(new WeightBudget(900), "https://binance-400.test");
    await expect(fetchJson("/api/v3/klines?symbol=NOPE")).rejects.toMatchObject({ status: 400 });
  });

  it("goes through the shared Binance breaker and reports weight to its own budget", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply(200, [{ symbol: "BTCUSDT" }], { "x-mbx-used-weight-1m": "4500" }))
      .mockResolvedValueOnce(reply(429, "slow down", { "retry-after": "30" }));
    vi.stubGlobal("fetch", fetchMock);
    const budget = new WeightBudget(900);
    const fetchJson = binanceFetcher(budget, "https://binance.test");

    expect(await fetchJson("/api/v3/ticker/24hr")).toEqual([{ symbol: "BTCUSDT" }]);
    expect(fetchMock.mock.calls[0][0]).toBe("https://binance.test/api/v3/ticker/24hr");
    // 4500 of 6000 is past the 70% back-off line: background work pauses until the next minute.
    expect(budget.pausedUntil).toBeGreaterThan(Date.now());

    await expect(fetchJson("/api/v3/klines?symbol=BTCUSDT")).rejects.toMatchObject({ status: 503, retryAfterMs: expect.any(Number) });
    expect(budget.pausedUntil).toBeGreaterThanOrEqual(Date.now() + 29_000);

    // The 429 opened the venue breaker every Binance caller shares: the chart path now fails fast too.
    expect(breakerFor("Binance").blockedFor()).toBeGreaterThan(0);
    await expect(getJson("Binance", "https://binance.test/api/v3/depth")).rejects.toBeInstanceOf(UpstreamError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
