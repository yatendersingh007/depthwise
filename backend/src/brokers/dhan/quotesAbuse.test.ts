import { describe, expect, it } from "vitest";
import { UpstreamError } from "../../exchanges/http.js";
import type { DhanInstrument } from "./instruments.js";
import { MAX_QUEUED_WAITERS, QuoteBatcher } from "./quotes.js";

/**
 * Security validation C, lead 19: every whole-universe quote request used to register one waiter and a
 * few promises per instrument, with no limit across requests and no sharing between identical ones, so
 * requests that stay in flight for the 10 to 20 s the paced Dhan quote queue needs piled up
 * (requests in flight times 10,000 waiters). The test counts waiters held, not bytes or time.
 */

const UNIVERSE = 10_000;
const inst = (n: number): DhanInstrument => ({
  symbol: `S${n}`,
  segment: "NSE_EQ",
  securityId: String(1000 + n),
  instrument: "EQUITY",
  exchange: "NSE",
  name: "x",
  underlying: `S${n}`,
  assetClass: "stock",
  tickSize: 0.05,
  lotSize: 1,
  calendarId: "XNSE",
});
const ALL = Array.from({ length: UNIVERSE }, (_, i) => inst(i));

/** A Dhan whose quote call answers only when the test says so (the real one is paced about 1.05 s apart). */
function slowDhan() {
  const waiting: (() => void)[] = [];
  const fetchQuotes = (list: DhanInstrument[]) =>
    new Promise<Map<DhanInstrument, { last_price: number }>>((resolve) => waiting.push(() => resolve(new Map(list.map((i) => [i, { last_price: 1 }])))));
  /** Answers calls until none is waiting. */
  const drain = async () => {
    for (let spins = 0; spins < 10_000; spins++) {
      const next = waiting.shift();
      if (next) next();
      await new Promise((r) => setImmediate(r));
      if (!waiting.length) {
        await new Promise((r) => setImmediate(r));
        if (!waiting.length) return;
      }
    }
  };
  return { fetchQuotes, drain, calls: () => waiting.length };
}

describe("lead 19: waiters held by the quote batcher", () => {
  it("identical whole-universe requests share one set of waiters and one run of upstream calls", async () => {
    const d = slowDhan();
    const b = new QuoteBatcher(d.fetchQuotes, { ttlMs: 4000 });
    const requests = Array.from({ length: 50 }, () => b.get(ALL));
    await new Promise((r) => setImmediate(r));
    console.log(`[lead 19] 50 identical ${UNIVERSE} instrument requests in flight: ${b.waiting} waiters held (50 x ${UNIVERSE} = ${50 * UNIVERSE} before)`);
    expect(b.waiting).toBeLessThanOrEqual(UNIVERSE);
    await d.drain();
    const results = await Promise.all(requests);
    expect(results.every((m) => m.size === UNIVERSE)).toBe(true);
    expect(b.calls).toBe(UNIVERSE / 1000);
    expect(b.waiting).toBe(0);
  });

  it("never holds more than MAX_QUEUED_WAITERS, even for requests that differ", async () => {
    const d = slowDhan();
    const b = new QuoteBatcher(d.fetchQuotes, { ttlMs: 4000 });
    let peak = 0;
    const accepted: Promise<unknown>[] = [];
    let refused: unknown;
    // 60 requests, each a different 9,000 instrument window, so nothing can be shared by identity.
    for (let i = 0; i < 60; i++) {
      const p = b.get(ALL.slice(i, i + 9000));
      p.catch(() => undefined);
      accepted.push(p);
      peak = Math.max(peak, b.waiting);
      await Promise.resolve();
    }
    for (const p of accepted) {
      try {
        await Promise.race([p, new Promise((_, rej) => setImmediate(() => rej(new Error("pending")))) ]);
      } catch (err) {
        if (err instanceof UpstreamError) refused ??= err;
      }
    }
    console.log(`[lead 19] 60 distinct 9,000 instrument requests in flight: peak ${peak} waiters (cap ${MAX_QUEUED_WAITERS})`);
    expect(peak).toBeLessThanOrEqual(MAX_QUEUED_WAITERS);
    expect(refused).toMatchObject({ venue: "Dhan", status: 503 });
    expect((refused as UpstreamError).retryAfterMs).toBeGreaterThan(0);
    await d.drain();
    expect(b.waiting).toBe(0);
    // Once drained, a fresh request is served again.
    const again = b.get(ALL.slice(0, 500));
    await d.drain();
    expect((await again).size).toBe(500);
  });

  it("releases its waiters when the upstream call fails", async () => {
    let fail = true;
    const b = new QuoteBatcher(async (list) => {
      if (fail) throw new Error("Dhan 500");
      return new Map(list.map((i) => [i, { last_price: 1 }]));
    });
    await expect(b.get(ALL.slice(0, 3000))).rejects.toThrow("Dhan 500");
    expect(b.waiting).toBe(0);
    fail = false;
    expect((await b.get(ALL.slice(0, 10))).size).toBe(10);
  });
});
