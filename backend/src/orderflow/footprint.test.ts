import { describe, expect, it } from "vitest";
import type { Trade } from "../binance/rest.js";
import { FootprintBook, SizeDistribution } from "./footprint.js";

const opts = { retentionMs: 60 * 60_000, tickBps: 10, largeQuantile: 0.99, warmup: 50 };
const trade = (id: number, price: number, qty: number, time: number, sell = false): Trade => ({ id, price, qty, time, sell });

describe("FootprintBook", () => {
  it("splits volume into bid/ask per price level and 1-minute bar", () => {
    const book = new FootprintBook(opts); // first price 100 → tick 0.1
    book.ingestLive([
      trade(1, 100, 2, 0),
      trade(2, 100.02, 1, 1000, true),
      trade(3, 100.15, 3, 2000),
      trade(4, 100.01, 5, 61_000, true),
    ]);
    expect(book.tick).toBe(0.1);
    const snap = book.snapshot();
    expect(snap.bars).toHaveLength(2);
    const [first, second] = snap.bars;
    expect(first.t).toBe(0);
    expect(first.lv).toEqual([
      [1000, 1, 2],
      [1001, 0, 3],
    ]);
    expect(first.b).toBe(5);
    expect(first.s).toBe(1);
    expect(second).toEqual({ t: 60, lv: [[1000, 5, 0]], b: 0, s: 5 });
    expect(snap.coverageStart).toBe(0);
  });

  it("ignores duplicate live trades and backfills only older ids", () => {
    const book = new FootprintBook(opts);
    book.ingestLive([trade(10, 100, 1, 10_000), trade(11, 100, 1, 11_000)]);
    expect(book.ingestLive([trade(11, 100, 1, 11_000), trade(12, 100, 1, 12_000)])).toBe(1);
    expect(book.ingestBackfill([trade(8, 100, 1, 8000), trade(9, 100, 1, 9000), trade(10, 100, 1, 10_000)])).toBe(2);
    expect(book.oldestId).toBe(8);
    expect(book.snapshot().bars[0].b).toBe(5);
    expect(book.snapshot().coverageStart).toBe(8000);
  });

  it("pushes only bars changed by live trades", () => {
    const book = new FootprintBook(opts);
    book.ingestLive([trade(5, 100, 1, 120_000)]);
    book.ingestBackfill([trade(1, 100, 1, 0)]);
    const u = book.takeUpdates()!;
    expect(u.bars.map((b) => b.t)).toEqual([120]);
    expect(book.takeUpdates()).toBeNull();
  });

  it("prunes bars older than the retention", () => {
    const book = new FootprintBook({ ...opts, retentionMs: 5 * 60_000 });
    book.ingestLive([trade(1, 100, 1, 0), trade(2, 100, 1, 10 * 60_000)]);
    expect(book.snapshot().bars.map((b) => b.t)).toEqual([600]);
    expect(book.snapshot().coverageStart).toBe(5 * 60_000);
  });

  it("flags trades above the learned size quantile as large", () => {
    const book = new FootprintBook(opts);
    const trades = Array.from({ length: 300 }, (_, i) => trade(i + 1, 100, 0.1, i * 100));
    trades.push(trade(301, 100, 50, 40_000, true));
    book.ingestLive(trades);
    const { large, threshold } = book.snapshot();
    expect(threshold).not.toBeNull();
    expect(threshold!).toBeLessThan(5000);
    expect(large).toEqual([{ t: 40_000, p: 100, q: 50, s: true }]);
    expect(book.takeUpdates()!.large).toHaveLength(1);
  });
});

describe("SizeDistribution", () => {
  it("estimates quantiles within one log bin", () => {
    const d = new SizeDistribution();
    for (let i = 1; i <= 1000; i++) d.add(i);
    const p50 = d.quantile(0.5)!;
    expect(p50).toBeGreaterThan(450);
    expect(p50).toBeLessThan(600);
    expect(d.quantile(1)!).toBeGreaterThanOrEqual(1000);
  });

  it("returns null when empty", () => {
    expect(new SizeDistribution().quantile(0.5)).toBeNull();
  });
});
