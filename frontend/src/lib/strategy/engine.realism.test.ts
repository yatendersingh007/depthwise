import { describe, expect, it } from "vitest";
import type { Candle } from "../types";
import { FUNDING_INTERVAL_SEC, fundingEvents, fundingRateAt, fundingSpacing, liquidationDistancePct, runEngine, type AssetData, type EngineConfig, type Order, type Strategy } from "./engine";
import { computeMetrics } from "./metrics";
import { specStrategy } from "./rules";
import { parseStrategySpec, type StrategySpec } from "./spec";

const H = 3600;
// Starts on a funding time (multiple of 8h) so funding cases are easy to count.
const T0 = 1_700_006_400;
const bar = (i: number, o: number, h: number, l: number, c: number, step = H): Candle => ({ time: T0 + i * step, open: o, high: h, low: l, close: c, volume: 1 });
const flatBar = (i: number, p = 100) => bar(i, p, p, p, p);
const asset = (candles: Candle[], extra: Partial<AssetData> = {}): AssetData => ({ symbol: "TESTUSDT", candles, tickSize: 0.01, ...extra });
const free: EngineConfig = { capital: 10_000, commissionPct: 0, slippageBps: 0, slippageTicks: 0, fill: "nextOpen" };
const scripted = (orders: Record<number, Order>): Strategy => ({ onBar: ({ index }) => orders[index] ?? null });
const long = (value = 100, extra: Partial<Extract<Order, { type: "entry" }>> = {}): Order => ({ type: "entry", side: "long", sizing: { type: "percentEquity", value }, ...extra });
const short = (value = 100): Order => ({ type: "entry", side: "short", sizing: { type: "percentEquity", value } });

describe("pyramiding (strategy-13)", () => {
  const candles = Array.from({ length: 8 }, (_, i) => flatBar(i, 100 + i));
  const orders = { 0: long(20), 1: long(20), 2: long(20), 3: long(20), 5: { type: "exit" } as Order };

  it("ignores repeat entries without pyramiding", () => {
    const r = runEngine([asset(candles)], scripted(orders), free);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0].entryTime).toBe(candles[1].time);
  });

  it("adds up to the pyramiding limit; each entry is its own trade and all close together", () => {
    const r = runEngine([asset(candles)], scripted(orders), { ...free, pyramiding: 2 });
    expect(r.trades).toHaveLength(3);
    expect(r.trades.map((t) => t.entryPrice)).toEqual([101, 102, 103]);
    expect(new Set(r.trades.map((t) => t.exitTime)).size).toBe(1);
    expect(r.trades[1].entryReason).toBe("Long add");
    // Equity grows by every lot's gain.
    const gain = r.trades.reduce((s, t) => s + t.pnl, 0);
    expect(r.equity.at(-1)!.value).toBeCloseTo(10_000 + gain);
  });

  it("shows the whole position to the strategy (average price, entries)", () => {
    const seen: { entries: number; entryPrice: number }[] = [];
    const strategy: Strategy = {
      onBar: ({ index, position }) => {
        if (position) seen.push({ entries: position.entries, entryPrice: position.entryPrice });
        return index < 3 ? long(10) : null;
      },
    };
    runEngine([asset(candles)], strategy, { ...free, pyramiding: 5 });
    const last = seen.at(-1)!;
    expect(last.entries).toBe(3);
    expect(last.entryPrice).toBeCloseTo((101 * 1 + 102 * 1.0 + 103 * 1.0) / 3, 0);
  });

  it("adds share the first entry's stop", () => {
    const c = [flatBar(0), flatBar(1), flatBar(2, 104), bar(3, 104, 104, 90, 95), flatBar(4, 95)];
    const r = runEngine([asset(c)], scripted({ 0: long(20, { stop: { kind: "pct", value: 5 } }), 1: long(20, { stop: { kind: "pct", value: 50 } }) }), { ...free, pyramiding: 1 });
    expect(r.trades).toHaveLength(2);
    expect(r.trades.every((t) => t.exitReason === "stop" && Math.abs(t.exitPrice - 95) < 1e-9)).toBe(true);
  });

  it("rule specs add on repeat entry signals when pyramiding allows", () => {
    const spec: StrategySpec = {
      version: 1,
      name: "Always in",
      direction: "long",
      entry: { long: { type: "group", logic: "and", conditions: [{ type: "compare", left: { type: "price", source: "close" }, op: ">", right: { type: "const", value: 0 } }] } },
      exit: {},
      sizing: { type: "percentEquity", value: 10 },
      risk: {},
    };
    const parsed = parseStrategySpec(spec);
    expect(parsed.ok).toBe(true);
    const a = [asset(candles)];
    const none = runEngine(a, specStrategy(spec, a), free);
    const three = runEngine(a, specStrategy(spec, a), { ...free, pyramiding: 2 });
    expect(none.open).toHaveLength(1);
    expect(three.open).toHaveLength(3);
  });
});

describe("leverage and liquidation (strategy-13)", () => {
  it("keeps 1x as the default exposure cap", () => {
    const r = runEngine([asset([flatBar(0), flatBar(1), flatBar(2)])], scripted({ 0: long(100) }), free);
    expect(r.open[0].qty * 100).toBeCloseTo(10_000);
  });

  it("scales exposure with leverage", () => {
    const r = runEngine([asset([flatBar(0), flatBar(1), flatBar(2)])], scripted({ 0: long(100) }), { ...free, leverage: 3 });
    expect(r.open[0].qty * 100).toBeCloseTo(30_000);
    expect(r.liquidations).toBe(0);
  });

  it("liquidates a long when equity falls to the maintenance margin", () => {
    const c = [flatBar(0), flatBar(1), bar(2, 100, 100, 70, 72), flatBar(3, 72)];
    const r = runEngine([asset(c)], scripted({ 0: long(100) }), { ...free, leverage: 5, maintenancePct: 0.5 });
    expect(r.trades).toHaveLength(1);
    const t = r.trades[0];
    expect(t.exitReason).toBe("liquidation");
    // qty 500, cash -40,000: 40,000 / (500 × 0.995).
    expect(t.exitPrice).toBeCloseTo(40_000 / (500 * 0.995), 6);
    expect(r.liquidations).toBe(1);
    const m = computeMetrics(r, H);
    expect(m.liquidations).toBe(1);
    // What is left is the maintenance margin.
    expect(r.equity.at(-1)!.value).toBeCloseTo(0.005 * 500 * t.exitPrice, 4);
  });

  it("liquidates a short on a squeeze, and the stop wins when it is nearer", () => {
    const c = [flatBar(0), flatBar(1), bar(2, 100, 140, 100, 130), flatBar(3, 130)];
    const r = runEngine([asset(c)], scripted({ 0: short(100) }), { ...free, leverage: 4 });
    expect(r.trades[0].exitReason).toBe("liquidation");
    const s = runEngine([asset(c)], scripted({ 0: { ...short(100), stop: { kind: "pct", value: 10 } } as Order }), { ...free, leverage: 4 });
    expect(s.trades[0].exitReason).toBe("stop");
    expect(s.trades[0].exitPrice).toBeCloseTo(110);
  });

  it("never liquidates at 1x", () => {
    const c = [flatBar(0), flatBar(1), bar(2, 100, 400, 100, 390), flatBar(3, 390)];
    const r = runEngine([asset(c)], scripted({ 0: short(100) }), free);
    expect(r.trades).toHaveLength(0);
    expect(r.open[0].side).toBe("short");
  });

  it("estimates the liquidation distance", () => {
    expect(liquidationDistancePct(1)).toBeNull();
    const d = liquidationDistancePct(5, 0.5)!;
    expect(d).toBeGreaterThan(19);
    expect(d).toBeLessThan(20);
    expect(liquidationDistancePct(10)!).toBeLessThan(10);
  });
});

describe("maker / taker fees (strategy-14)", () => {
  it("charges the maker rate on take-profit fills and the taker rate elsewhere", () => {
    const c = [flatBar(0), flatBar(1), bar(2, 100, 112, 100, 111), flatBar(3, 111), bar(4, 111, 111, 80, 85)];
    const cfg = { ...free, commissionPct: 0.1, makerCommissionPct: 0.02 };
    const r = runEngine([asset(c)], scripted({ 0: long(50, { take: { kind: "pct", value: 10 } }), 3: long(50, { stop: { kind: "pct", value: 5 } }) }), cfg);
    const [tp, sl] = r.trades;
    expect(tp.exitReason).toBe("take");
    expect(tp.fees).toBeCloseTo(tp.qty * 100 * 0.001 + tp.qty * 110 * 0.0002, 6);
    expect(sl.exitReason).toBe("stop");
    expect(sl.fees).toBeCloseTo(sl.qty * sl.entryPrice * 0.001 + sl.qty * sl.exitPrice * 0.001, 6);
  });

  it("uses one rate for both when no maker rate is set", () => {
    const c = [flatBar(0), flatBar(1), bar(2, 100, 112, 100, 111)];
    const r = runEngine([asset(c)], scripted({ 0: long(50, { take: { kind: "pct", value: 10 } }) }), { ...free, commissionPct: 0.1 });
    expect(r.trades[0].fees).toBeCloseTo(r.trades[0].qty * (100 + 110) * 0.001, 6);
  });
});

describe("perpetual funding (strategy-14)", () => {
  // 25 hourly bars: funding times at bars 8, 16 and 24.
  const candles = Array.from({ length: 25 }, (_, i) => flatBar(i, 100));

  it("charges longs and pays shorts at each funding time held", () => {
    const cfg = { ...free, funding: { ratePct: 0.01 } };
    const l = runEngine([asset(candles)], scripted({ 0: long(100), 20: { type: "exit" } }), cfg);
    const t = l.trades[0];
    // Entered at bar 1, exited at bar 21: funding at bars 8 and 16.
    expect(t.funding).toBeCloseTo(2 * 10_000 * 0.0001, 6);
    expect(t.pnl).toBeCloseTo(-t.funding!, 6);
    expect(l.funding).toBeCloseTo(t.funding!, 6);
    expect(l.equity.at(-1)!.value).toBeCloseTo(10_000 - t.funding!, 6);

    const s = runEngine([asset(candles)], scripted({ 0: short(100), 20: { type: "exit" } }), cfg);
    expect(s.trades[0].funding).toBeCloseTo(-2, 6);
    expect(s.trades[0].pnl).toBeCloseTo(2, 6);
  });

  it("uses settled rates where they exist and the estimate elsewhere", () => {
    const history = { TESTUSDT: [{ time: T0 + 8 * H, ratePct: 0.05 }] };
    const r = runEngine([asset(candles)], scripted({ 0: long(100) }), { ...free, funding: { ratePct: 0.01, history } });
    // Bars 8 (settled 0.05%), 16 and 24 (estimate 0.01%), still open at the end.
    expect(r.open[0].funding).toBeCloseTo(10_000 * (0.0005 + 0.0001 + 0.0001), 6);
    expect(computeMetrics(r, H).funding).toBeCloseTo(r.open[0].funding!, 6);
  });

  it("charges every settlement of a venue that settles every 4 hours, not just the 8-hour marks", () => {
    // Settled rows every 4 h over the 24 hours.
    const rows = Array.from({ length: 7 }, (_, k) => ({ time: T0 + k * 4 * H, ratePct: 0.02 }));
    const r = runEngine([asset(candles)], scripted({ 0: long(100) }), { ...free, funding: { ratePct: 0.01, history: { TESTUSDT: rows } } });
    // Held from bar 1: the rows at 4, 8, 12, 16, 20 and 24 h.
    expect(r.open[0].funding).toBeCloseTo(6 * 10_000 * 0.0002, 6);
    expect(fundingSpacing(rows)).toBe(4 * H);
  });

  it("continues the history's own spacing past its last row, at the estimate", () => {
    const events = fundingEvents([{ time: 0, ratePct: 0.1 }, { time: H, ratePct: 0.2 }, { time: 2 * H, ratePct: 0.3 }], 0, 4 * H, FUNDING_INTERVAL_SEC, 0.01);
    expect(events).toEqual([
      { time: H, ratePct: 0.2 },
      { time: 2 * H, ratePct: 0.3 },
      { time: 3 * H, ratePct: 0.01 },
      { time: 4 * H, ratePct: 0.01 },
    ]);
    // No history: the 8-hour grid at the estimate.
    expect(fundingEvents(undefined, 0, 16 * H, FUNDING_INTERVAL_SEC, 0.01).map((e) => e.time)).toEqual([8 * H, 16 * H]);
  });

  it("with close fills, counts funding from the real fill at the bar's close, and up to the exit close", () => {
    const D = 24 * H;
    const daily = Array.from({ length: 5 }, (_, i) => bar(i, 100, 100, 100, 100, D));
    // Day 0's settlements carry a big rate: a position filled at day 0's close must not pay them.
    const rows = Array.from({ length: 16 }, (_, k) => ({ time: T0 + k * 8 * H, ratePct: k < 3 ? 0.5 : 0.01 }));
    const r = runEngine([asset(daily)], scripted({ 0: long(100), 2: { type: "exit" } }), { ...free, fill: "close", funding: { ratePct: 0.01, history: { TESTUSDT: rows } } });
    const t = r.trades[0];
    // Filled at day 1 00:00, closed at day 3 00:00: day 1 08/16, day 2 00/08/16, day 3 00.
    expect(t.funding).toBeCloseTo(6 * 10_000 * 0.0001, 6);
  });

  it("charges nothing without funding", () => {
    const r = runEngine([asset(candles)], scripted({ 0: long(100), 20: { type: "exit" } }), free);
    expect(r.trades[0].funding).toBeUndefined();
    expect(r.funding).toBe(0);
  });

  it("looks up the rate for a funding time", () => {
    const hist = [
      { time: 0, ratePct: 0.1 },
      { time: FUNDING_INTERVAL_SEC, ratePct: 0.2 },
    ];
    expect(fundingRateAt(hist, FUNDING_INTERVAL_SEC, FUNDING_INTERVAL_SEC, 0.01)).toBe(0.2);
    expect(fundingRateAt(hist, FUNDING_INTERVAL_SEC + 60, FUNDING_INTERVAL_SEC, 0.01)).toBe(0.2);
    expect(fundingRateAt(hist, 3 * FUNDING_INTERVAL_SEC, FUNDING_INTERVAL_SEC, 0.01)).toBe(0.01);
    expect(fundingRateAt(hist, -1, FUNDING_INTERVAL_SEC, 0.01)).toBe(0.01);
    expect(fundingRateAt(undefined, 0, FUNDING_INTERVAL_SEC, 0.03)).toBe(0.03);
  });
});

describe("intrabar precision (strategy-16)", () => {
  // Bar 2 touches both the 5% stop (95) and the 5% target (105).
  const candles = [flatBar(0), flatBar(1), bar(2, 100, 106, 94, 100), flatBar(3)];
  const order = long(100, { stop: { kind: "pct", value: 5 }, take: { kind: "pct", value: 5 } });
  /** 15-minute candles inside bar 2. */
  const fine = (path: [number, number, number, number][]): Candle[] =>
    path.map(([o, h, l, c], k) => ({ time: candles[2].time + k * 900, open: o, high: h, low: l, close: c, volume: 1 }));

  it("assumes the stop without finer candles", () => {
    const r = runEngine([asset(candles)], scripted({ 0: order }), free);
    expect(r.trades[0].exitReason).toBe("stop");
    expect(r.intrabarBars).toBe(0);
  });

  it("follows the finer candles when the target came first", () => {
    const intrabar = fine([
      [100, 102, 99, 101],
      [101, 106, 101, 104],
      [104, 104, 94, 96],
      [96, 100, 95, 100],
    ]);
    const r = runEngine([asset(candles, { intrabar })], scripted({ 0: order }), free);
    expect(r.trades[0].exitReason).toBe("take");
    expect(r.trades[0].exitPrice).toBeCloseTo(105);
    expect(r.trades[0].exitTime).toBe(candles[2].time);
    expect(r.intrabarBars).toBe(1);
  });

  it("still takes the stop when the finer candles show it first", () => {
    const intrabar = fine([
      [100, 100, 94, 95],
      [95, 106, 95, 104],
    ]);
    const r = runEngine([asset(candles, { intrabar })], scripted({ 0: order }), free);
    expect(r.trades[0].exitReason).toBe("stop");
    expect(r.trades[0].exitPrice).toBeCloseTo(95);
  });

  it("ignores finer candles outside the bar", () => {
    const intrabar: Candle[] = [{ time: candles[3].time + 60, open: 100, high: 200, low: 1, close: 100, volume: 1 }];
    const r = runEngine([asset(candles, { intrabar })], scripted({ 0: order }), free);
    expect(r.trades[0].exitReason).toBe("stop");
  });
});
