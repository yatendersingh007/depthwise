import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpstreamError } from "../exchanges/http.js";
import type { StreamMessage } from "../exchanges/types.js";
import { RateBudget } from "./budget.js";
import { PollingSource } from "./polling.js";

const ticker = (stream: string, price: number): StreamMessage => ({
  type: "ticker",
  stream,
  ticker: { symbol: stream, price, open: price, high: price, low: price, changePct: 0, quoteVolume: 0 },
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("PollingSource", () => {
  it("makes one batch call for every open topic, however many subscribers", async () => {
    const fetchBatch = vi.fn(async (topics: string[]) => topics.map((t) => ticker(t, 1)));
    const src = new PollingSource({ name: "fx", intervalMs: 10_000, fetchBatch });
    const got: StreamMessage[] = [];
    src.on("message", (m: StreamMessage) => got.push(m));
    src.subscribe("EURUSD");
    src.subscribe("EURUSD");
    src.subscribe("USDINR");
    await flush();
    fetchBatch.mockClear();
    got.length = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchBatch).toHaveBeenCalledTimes(1);
    expect(fetchBatch).toHaveBeenCalledWith(["EURUSD", "USDINR"]);
    expect(got.map((m) => m.stream).sort()).toEqual(["EURUSD", "USDINR"]);
  });

  it("polls right away for a new topic, stops with the last unsubscribe and drops unknown streams", async () => {
    const fetchBatch = vi.fn(async (topics: string[]) => [...topics.map((t) => ticker(t, 2)), ticker("NOT_ASKED", 3)]);
    const src = new PollingSource({ name: "fx", intervalMs: 5000, fetchBatch });
    const got: string[] = [];
    src.on("message", (m: StreamMessage) => got.push(m.stream));
    src.subscribe("EURUSD");
    await flush();
    expect(fetchBatch).toHaveBeenCalledTimes(1);
    expect(got).toEqual(["EURUSD"]);
    src.unsubscribe("EURUSD");
    expect(src.polling).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchBatch).toHaveBeenCalledTimes(1);
  });

  it("pauses while the market is closed", async () => {
    let open = false;
    const fetchBatch = vi.fn(async () => []);
    const src = new PollingSource({ name: "eod", intervalMs: 1000, fetchBatch, isOpen: () => open });
    src.subscribe("WTI");
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchBatch).not.toHaveBeenCalled();
    open = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchBatch).toHaveBeenCalledTimes(1);
  });

  it("spends from its budget, skips ticks when it is spent, and pauses it when throttled", async () => {
    const budget = new RateBudget("p", { perMinute: 2 }, () => Date.now());
    const fetchBatch = vi
      .fn<(topics: string[]) => Promise<StreamMessage[]>>()
      .mockRejectedValueOnce(new UpstreamError("P", 503, "throttled", false, 30_000))
      .mockResolvedValue([]);
    const src = new PollingSource({ name: "p", intervalMs: 1000, fetchBatch, budget, priority: "interactive" });
    src.subscribe("A");
    await flush();
    expect(fetchBatch).toHaveBeenCalledTimes(1);
    expect(budget.pausedUntil).toBeGreaterThan(Date.now());
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchBatch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(11_000);
    // Resumed after the pause; the per-minute budget of 2 then caps further calls.
    expect(fetchBatch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchBatch).toHaveBeenCalledTimes(2);
  });

  it("reports failures as status events and recovers", async () => {
    const fetchBatch = vi
      .fn<(topics: string[]) => Promise<StreamMessage[]>>()
      .mockRejectedValueOnce(new UpstreamError("P", 451, "blocked", true))
      .mockResolvedValue([]);
    const src = new PollingSource({ name: "p", intervalMs: 1000, fetchBatch });
    const statuses: unknown[] = [];
    src.on("status", (s) => statuses.push(s));
    src.subscribe("A");
    await flush();
    expect(src.status).toEqual({ ok: false, blocked: true, error: "blocked" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(src.status).toEqual({ ok: true });
    expect(statuses).toHaveLength(2);
  });
});
