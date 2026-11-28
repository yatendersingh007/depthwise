import { describe, expect, it } from "vitest";
import { DEFAULT_BACKTEST, downsample, runBacktest, type BacktestSettings, type EquityPoint, valueAtOrBefore } from "./backtest";
import { HOUR, T0, flatSeries } from "./testing/candles";

/**
 * Close-vs-SMA(2) crossover on flat bars, so every fill price is a close:
 * bar 3 crosses up (long filled at bar 4's open, 10) and bar 6 crosses down
 * (exit or reversal filled at bar 7's open, 9).
 */
const PRICES = [10, 9, 8, 9, 10, 12, 11, 9, 8];
const candles = flatSeries(PRICES);

const settings = (over: Partial<BacktestSettings> = {}): BacktestSettings => ({
  ...DEFAULT_BACKTEST,
  maCross: { type: "sma", fast: 1, slow: 2 },
  capital: 1000,
  sizePct: 100,
  feePct: 0,
  ...over,
});

describe("runBacktest", () => {
  it("fills signals at the next bar's open (no look-ahead)", () => {
    const { trades, stats } = runBacktest(candles, settings());
    expect(trades).toHaveLength(1);
    const [t] = trades;
    expect(t).toMatchObject({ side: "long", entryPrice: 10, exitPrice: 9, exitReason: "signal", qty: 100 });
    expect(t.entryTime).toBe(T0 + 4 * HOUR);
    expect(t.exitTime).toBe(T0 + 7 * HOUR);
    expect(t.pnl).toBeCloseTo(-100);
    expect(stats.netProfit).toBeCloseTo(-100);
    expect(stats.netProfitPct).toBeCloseTo(-10);
  });

  it("charges commission on both sides", () => {
    const { trades, stats } = runBacktest(candles, settings({ feePct: 0.1 }));
    // Entry fee 1000 * 0.1% = 1, exit fee 900 * 0.1% = 0.9.
    expect(trades[0].pnl).toBeCloseTo(-101.9);
    expect(stats.fees).toBeCloseTo(1.9);
    expect(stats.netProfit).toBeCloseTo(-101.9);
  });

  it("reverses into a short and closes it at the last bar when trading both ways", () => {
    const { trades, stats, equity } = runBacktest(candles, settings({ direction: "both" }));
    expect(trades.map((t) => [t.side, t.exitReason])).toEqual([
      ["long", "signal"],
      ["short", "end"],
    ]);
    expect(trades[1]).toMatchObject({ entryPrice: 9, exitPrice: 8 });
    expect(trades[1].pnl).toBeCloseTo(100);
    expect(equity[equity.length - 1].value).toBeCloseTo(1000);
    expect(stats.netProfit).toBeCloseTo(0);
  });

  it("exits on the stop loss inside a bar, at the stop or a worse open", () => {
    const wick = candles.map((c, i) => (i === 5 ? { ...c, open: 10, low: 9 } : c));
    const { trades } = runBacktest(wick, settings({ stopPct: 5 }));
    expect(trades[0]).toMatchObject({ exitReason: "stop", exitPrice: 9.5, exitTime: T0 + 5 * HOUR });
  });

  it("takes profit at the target, or at a better gap open", () => {
    const wick = candles.map((c, i) => (i === 5 ? { ...c, open: 11 } : c));
    const { trades } = runBacktest(wick, settings({ takePct: 15 }));
    expect(trades[0]).toMatchObject({ exitReason: "take", exitPrice: 11.5, exitTime: T0 + 5 * HOUR });
    expect(trades[0].pnl).toBeCloseTo(150);

    const gapped = runBacktest(candles, settings({ takePct: 15 })).trades[0];
    expect(gapped).toMatchObject({ exitReason: "take", exitPrice: 12 });
  });

  it("reports drawdown, win rate, profit factor and buy & hold", () => {
    const { stats, benchmark, equity } = runBacktest(candles, settings());
    expect(equity.map((p) => p.value)).toEqual([1000, 1000, 1000, 1000, 1000, 1200, 1100, 900, 900]);
    expect(stats.maxDrawdown).toBeCloseTo(300);
    expect(stats.maxDrawdownPct).toBeCloseTo(25);
    expect(stats.winRate).toBe(0);
    expect(stats.profitFactor).toBe(0);
    expect(stats.buyHoldPct).toBeCloseTo(-20);
    expect(benchmark[benchmark.length - 1].value).toBeCloseTo(800);
  });

  it("handles empty history", () => {
    const r = runBacktest([], settings());
    expect(r.trades).toEqual([]);
    expect(r.equity).toEqual([]);
    expect(r.stats.netProfit).toBe(0);
  });

  it("runs every built-in strategy without throwing", () => {
    const wave = flatSeries(Array.from({ length: 300 }, (_, i) => 100 + 20 * Math.sin(i / 8)));
    for (const strategy of ["maCross", "rsiReversion", "macdCross", "bbReversion"] as const) {
      const r = runBacktest(wave, { ...DEFAULT_BACKTEST, strategy, direction: "both" });
      expect(r.equity).toHaveLength(wave.length);
      expect(r.trades.length).toBeGreaterThan(0);
      expect(Number.isFinite(r.stats.netProfit)).toBe(true);
    }
  });
});

describe("downsample", () => {
  const points: EquityPoint[] = Array.from({ length: 1000 }, (_, i) => ({ time: i, value: i === 400 ? -50 : i === 600 ? 5000 : i }));

  it("returns short series unchanged", () => {
    const short = points.slice(0, 10);
    expect(downsample(short, 100)).toBe(short);
  });

  it("thins long series while keeping extremes and the last point", () => {
    const out = downsample(points, 100);
    expect(out.length).toBeLessThanOrEqual(102);
    expect(out.some((p) => p.value === -50)).toBe(true);
    expect(out.some((p) => p.value === 5000)).toBe(true);
    expect(out[out.length - 1]).toBe(points[points.length - 1]);
    expect(out.every((p, i) => i === 0 || p.time > out[i - 1].time)).toBe(true);
  });
});

describe("valueAtOrBefore (the equity hover reads the full series, not the drawn one)", () => {
  const pts = [10, 20, 30, 40].map((time, i) => ({ time, value: 100 + i }));
  it("returns the last point at or before the time", () => {
    expect(valueAtOrBefore(pts, 10)).toBe(100);
    expect(valueAtOrBefore(pts, 25)).toBe(101);
    expect(valueAtOrBefore(pts, 40)).toBe(103);
    expect(valueAtOrBefore(pts, 999)).toBe(103);
  });
  it("is null before the first point and for an empty series", () => {
    expect(valueAtOrBefore(pts, 9)).toBeNull();
    expect(valueAtOrBefore([], 5)).toBeNull();
  });
  it("finds a value at every time of a long series that downsample() would have thinned", () => {
    const long = Array.from({ length: 10_000 }, (_, i) => ({ time: i * 60, value: Math.sin(i / 50) * 100 }));
    expect(downsample(long, 2000).length).toBeLessThan(long.length);
    for (let i = 0; i < long.length; i += 7) expect(valueAtOrBefore(long, i * 60)).toBe(long[i].value);
  });
});
