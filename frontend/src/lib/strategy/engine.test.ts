import { describe, expect, it } from "vitest";
import { DEFAULT_BACKTEST, runBacktest, type BacktestSettings } from "../backtest";
import type { Candle } from "../types";
import { buildAssumptions, historyShortfall } from "./assumptions";
import { estimateTickSize, runEngine, type AssetData, type EngineConfig, type Order, type Strategy } from "./engine";
import { runJob, type BacktestJob } from "./job";
import { CSV_COLUMNS, computeMetrics, drawdownSeries, monthlyReturns, tradesToCsv, type Metrics } from "./metrics";
import { applyParams, comboCount, gridCombos, listTunables, walkForwardWindows } from "./optimizer";
import { parseStrategySpec, type StrategySpec } from "./spec";
import { DEFAULT_PRESET_PARAMS, SCRIPT_TEMPLATE, SPEC_TEMPLATES, parseLegacyPreset, presetToSpec, type LegacyPreset } from "./templates";
import { pickBest, walkForward, type Executor } from "./walkforward";

const H = 3600;
const bar = (i: number, o: number, h: number, l: number, c: number): Candle => ({ time: 1_700_000_000 + i * H, open: o, high: h, low: l, close: c, volume: 1 });
const flat = (n: number, price = 100) => Array.from({ length: n }, (_, i) => bar(i, price, price, price, price));
const asset = (candles: Candle[], symbol = "TESTUSDT", tickSize = 0.01): AssetData => ({ symbol, candles, tickSize });
const free: EngineConfig = { capital: 10_000, commissionPct: 0, slippageBps: 0, slippageTicks: 0, fill: "nextOpen" };

/** A strategy that places `orders[i]` on bar i of every asset. */
const scripted = (orders: Record<number, Order>): Strategy => ({ onBar: ({ index }) => orders[index] ?? null });
const buy: Order = { type: "entry", side: "long", sizing: { type: "percentEquity", value: 100 } };

/** Smooth up-and-down wave, so crossover strategies trade. */
const wave = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const c = 100 + 20 * Math.sin(i / 15) + i * 0.05;
    const o = 100 + 20 * Math.sin((i - 1) / 15) + (i - 1) * 0.05;
    return bar(i, o, Math.max(o, c) + 0.5, Math.min(o, c) - 0.5, c);
  });

describe("engine fills", () => {
  it("fills a signal at the next bar's open by default", () => {
    const candles = [bar(0, 100, 101, 99, 100), bar(1, 105, 106, 104, 105), bar(2, 110, 111, 109, 110)];
    const r = runEngine([asset(candles)], scripted({ 0: buy }), free);
    expect(r.trades).toHaveLength(0);
    expect(r.open).toHaveLength(1);
    expect(r.open[0].entryPrice).toBe(105);
    expect(r.open[0].markPrice).toBe(110);
    expect(r.equity.at(-1)!.value).toBeCloseTo(10_000 * (110 / 105));
    // closeAtEnd flattens it instead (walk-forward folds).
    const flat = runEngine([asset(candles)], scripted({ 0: buy }), { ...free, closeAtEnd: true });
    expect(flat.open).toHaveLength(0);
    expect(flat.trades[0].exitReason).toBe("end");
    expect(flat.trades[0].exitPrice).toBe(110);
  });

  it("fills at the signal bar's close with the close model", () => {
    const candles = [bar(0, 100, 101, 99, 100), bar(1, 105, 106, 104, 105)];
    const r = runEngine([asset(candles)], scripted({ 0: buy }), { ...free, fill: "close" });
    expect(r.open[0].entryPrice).toBe(100);
    expect(r.open[0].bars).toBe(1);
  });

  it("charges commission and slippage (bps + ticks) against the trader", () => {
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 100, 100, 100), bar(2, 100, 100, 100, 100)];
    const cfg: EngineConfig = { ...free, commissionPct: 0.1, slippageBps: 10, slippageTicks: 2 };
    const r = runEngine([asset(candles, "X", 0.01)], scripted({ 0: buy, 1: { type: "exit" } }), cfg);
    const t = r.trades[0];
    expect(t.entryPrice).toBeCloseTo(100 * 1.001 + 0.02);
    expect(t.exitPrice).toBeCloseTo(100 * 0.999 - 0.02);
    expect(t.pnl).toBeLessThan(0);
    expect(r.fees).toBeCloseTo(t.fees);
    expect(r.slippage).toBeGreaterThan(0);
    expect(r.equity.at(-1)!.value).toBeCloseTo(10_000 + t.pnl);
  });

  it("assumes the stop fills first when a bar hits both stop and target", () => {
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 100, 100, 100), bar(2, 100, 120, 80, 100)];
    const order: Order = { ...buy, stop: { kind: "pct", value: 5 }, take: { kind: "pct", value: 5 } } as Order;
    const r = runEngine([asset(candles)], scripted({ 0: order }), free);
    expect(r.trades[0].exitReason).toBe("stop");
    expect(r.trades[0].exitPrice).toBeCloseTo(95);
  });

  it("fills a gap through the stop at the open", () => {
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 100, 100, 100), bar(2, 90, 91, 88, 89)];
    const order = { ...buy, stop: { kind: "pct", value: 5 } } as Order;
    const r = runEngine([asset(candles)], scripted({ 0: order }), free);
    expect(r.trades[0].exitPrice).toBe(90);
  });

  it("takes profit at the limit price without slippage", () => {
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 100, 100, 100), bar(2, 101, 112, 100, 111)];
    const order = { ...buy, take: { kind: "pct", value: 10 } } as Order;
    const r = runEngine([asset(candles)], scripted({ 0: order }), { ...free, slippageBps: 50 });
    expect(r.trades[0].exitReason).toBe("take");
    expect(r.trades[0].exitPrice).toBeCloseTo(r.trades[0].entryPrice * 1.1);
  });

  it("ratchets the trailing stop on later bars only", () => {
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 110, 100, 109), bar(2, 109, 120, 108, 119), bar(3, 119, 119, 100, 101)];
    const order = { ...buy, trail: { kind: "pct", value: 10 } } as Order;
    const r = runEngine([asset(candles)], scripted({ 0: order }), free);
    expect(r.trades[0].exitReason).toBe("trail");
    expect(r.trades[0].exitPrice).toBeCloseTo(108); // 120 high - 10%
    expect(r.trades[0].exitTime).toBe(candles[3].time);
  });

  it("sizes risk-percent orders by the stop distance and caps exposure at 1x", () => {
    const candles = flat(4);
    const order: Order = { type: "entry", side: "long", sizing: { type: "riskPercent", value: 1 }, stop: { kind: "pct", value: 2 } };
    const r = runEngine([asset(candles)], scripted({ 0: order }), free);
    // 1% of 10,000 = 100 risked over a 2-point stop → 50 units.
    expect(r.open[0].qty).toBeCloseTo(50);
    const big: Order = { type: "entry", side: "long", sizing: { type: "riskPercent", value: 10 }, stop: { kind: "pct", value: 1 } };
    expect(runEngine([asset(candles)], scripted({ 0: big }), free).open[0].qty).toBeCloseTo(100);
  });

  it("shares capital across symbols in a portfolio", () => {
    const half: Order = { type: "entry", side: "long", sizing: { type: "percentEquity", value: 60 } };
    const r = runEngine([asset(flat(4), "A"), asset(flat(4), "B")], scripted({ 0: half }), free);
    const [a, b] = r.open;
    expect(a.qty * a.entryPrice).toBeCloseTo(6000);
    expect(b.qty * b.entryPrice).toBeCloseTo(4000); // capped by the remaining equity
    expect(r.benchmark.at(-1)!.value).toBeCloseTo(10_000);
  });

  it("does not trade before startTime and keeps indicator history", () => {
    const candles = flat(10);
    const r = runEngine([asset(candles)], scripted({ 2: buy, 7: buy }), { ...free, startTime: candles[5].time });
    expect(r.equity[0].time).toBe(candles[5].time);
    expect(r.trades).toHaveLength(0);
    expect(r.open).toHaveLength(1);
    expect(r.open[0].entryTime).toBe(candles[8].time);
  });

  it("goes short and reverses", () => {
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 100, 100, 90), bar(2, 90, 90, 90, 90), bar(3, 95, 95, 95, 95)];
    const short: Order = { type: "entry", side: "short", sizing: { type: "percentEquity", value: 100 } };
    const r = runEngine([asset(candles)], scripted({ 0: short, 1: buy }), free);
    expect(r.trades[0].side).toBe("short");
    expect(r.trades[0].pnl).toBeCloseTo(10_000 * 0.1);
    expect(r.trades[0].exitNote).toMatch(/^Reversed/);
    expect(r.open[0].side).toBe("long");
  });

  it("estimates the tick size from prices", () => {
    expect(estimateTickSize([bar(0, 1.2345, 1.3, 1.2, 1.25)])).toBeCloseTo(0.0001);
    expect(estimateTickSize([bar(0, 100, 101, 99, 100)])).toBe(1);
  });
});

describe("rule specs", () => {
  const job = (spec: StrategySpec, candles: Candle[]): BacktestJob => ({ source: { kind: "rules", spec }, assets: [asset(candles)], config: free, intervalSec: H });

  it("validates every built-in template", () => {
    for (const t of SPEC_TEMPLATES) expect(parseStrategySpec(t.spec)).toEqual({ ok: true, spec: t.spec });
  });

  it("rejects malformed specs with paths and fills defaults", () => {
    const bad = parseStrategySpec({ version: 1, name: "x", direction: "long", entry: { long: { type: "group", logic: "xor", conditions: [] } } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.some((e) => e.startsWith("/entry/long/logic"))).toBe(true);
    const risk = parseStrategySpec({ ...SPEC_TEMPLATES[0].spec, sizing: { type: "riskPercent", value: 1 } });
    expect(risk.ok).toBe(false);
    const ok = parseStrategySpec({
      version: 1,
      name: "RSI",
      direction: "long",
      entry: { long: { type: "group", logic: "and", conditions: [{ type: "compare", left: { type: "indicator", indicator: "rsi" }, op: "<", right: { type: "const", value: 30 } }] } },
    });
    expect(ok.ok && ok.spec.entry.long!.conditions[0]).toMatchObject({ left: { params: { period: 14 } } });
  });

  it("trades the MA crossover template and never looks ahead", () => {
    const candles = wave(400);
    const base = runJob(job(SPEC_TEMPLATES[0].spec, candles));
    expect(base.result.trades.length).toBeGreaterThan(2);
    // Changing the future must not change any decision made before it.
    const cut = 250;
    const altered = candles.map((c, i) => (i > cut ? { ...c, open: 50, high: 51, low: 49, close: 50 } : c));
    const other = runJob(job(SPEC_TEMPLATES[0].spec, altered));
    const before = (ts: typeof base.result.trades) => ts.filter((t) => t.exitTime <= candles[cut].time);
    expect(before(other.result.trades)).toEqual(before(base.result.trades));
  });

  it("evaluates rising/falling and AND/OR groups", () => {
    const candles = Array.from({ length: 10 }, (_, i) => bar(i, 100 + i, 100 + i, 100 + i, 100 + i));
    const spec: StrategySpec = {
      ...SPEC_TEMPLATES[0].spec,
      entry: {
        long: {
          type: "group",
          logic: "or",
          conditions: [
            { type: "compare", left: { type: "price", source: "close" }, op: ">", right: { type: "const", value: 1000 } },
            { type: "group", logic: "and", conditions: [{ type: "trend", operand: { type: "price", source: "close" }, op: "rising", bars: 3 }] },
          ],
        },
      },
      exit: {},
    };
    const r = runJob(job(spec, candles));
    expect(r.result.open[0].entryTime).toBe(candles[4].time); // rising for 3 bars on bar 3, filled on bar 4
    // The OR branch that fired is the entry reason.
    expect(r.result.open[0].entryReason).toBe("Long entry: close is rising for 3 bars");
  });
});

describe("scripts", () => {
  const scriptJob = (code: string, params: Record<string, number> = {}): BacktestJob => ({
    source: { kind: "script", script: { code, params } },
    assets: [asset(wave(300))],
    config: free,
    intervalSec: H,
  });

  it("runs the example script", () => {
    const r = runJob(scriptJob(SCRIPT_TEMPLATE.code, SCRIPT_TEMPLATE.params));
    expect(r.result.trades.length).toBeGreaterThan(0);
  });

  it("exposes ctx, ta and logs", () => {
    const code = `function onBar(ctx, ta) {
      if (ctx.index === 30) ctx.log("rsi", Math.round(ta.rsi(14)));
      if (ctx.index === 30) ctx.buy({ stopPct: 50 });
      if (ctx.index === 40) ctx.close();
    }`;
    const r = runJob(scriptJob(code));
    expect(r.result.trades).toHaveLength(1);
    expect(r.result.trades[0].bars).toBe(10);
    expect(r.logs[0]).toMatch(/rsi \d+/);
  });

  it("refuses future data and reports errors with the bar", () => {
    expect(() => runJob(scriptJob("function onBar(ctx, ta) { ta.sma(5, 'close', -1); }"))).toThrow(/future/);
    expect(() => runJob(scriptJob("const x = 1;"))).toThrow(/onBar/);
    expect(() => runJob(scriptJob("function onBar(ctx) { if (ctx.index === 3) throw new Error('boom'); }"))).toThrow(/bar #3.*boom/);
  });
});

describe("metrics and report", () => {
  it("computes risk metrics, streaks, drawdown, monthly returns and CSV", () => {
    const r = runJob({ source: { kind: "rules", spec: SPEC_TEMPLATES[0].spec }, assets: [asset(wave(2000))], config: free, intervalSec: H });
    const m = r.metrics;
    expect(m.trades).toBe(r.result.trades.length);
    expect(m.exposurePct).toBeGreaterThan(0);
    expect(m.exposurePct).toBeLessThanOrEqual(100);
    expect(m.sharpe).not.toBeNull();
    expect(m.avgBarsInTrade).toBeGreaterThan(0);
    const dd = drawdownSeries(r.result.equity, 10_000);
    expect(Math.min(...dd.map((p) => p.value))).toBeCloseTo(-m.maxDrawdownPct);
    const months = monthlyReturns(r.result.equity, 10_000);
    const compounded = months.reduce((acc, row) => acc * (1 + row.total / 100), 1);
    expect((compounded - 1) * 100).toBeCloseTo(m.netProfitPct, 6);
    const csv = tradesToCsv(r.result.trades).split("\n");
    expect(csv).toHaveLength(r.result.trades.length + 1);
    expect(csv[0]).toMatch(/^#,symbol,side/);
  });

  it("counts consecutive losses", () => {
    const candles = flat(12);
    const orders: Record<number, Order> = {};
    for (let i = 0; i < 10; i += 2) {
      orders[i] = buy;
      orders[i + 1] = { type: "exit" };
    }
    const r = runEngine([asset(candles)], scripted(orders), { ...free, commissionPct: 0.1 });
    expect(computeMetrics(r, H).maxConsecutiveLosses).toBe(5);
  });
});

describe("optimizer and walk-forward", () => {
  const source = { kind: "rules" as const, spec: SPEC_TEMPLATES[0].spec };

  it("lists tunables and applies combinations by path", () => {
    const t = listTunables(source);
    const fast = t.find((x) => x.path === "/entry/long/conditions/0/left/params/period")!;
    expect(fast.value).toBe(9);
    const fastOf = (spec: StrategySpec) => {
      const c = spec.entry.long!.conditions[0];
      return c.type === "compare" && c.left.type === "indicator" ? c.left.params.period : null;
    };
    const next = applyParams(source, { [fast.path]: 5 });
    expect(next.kind === "rules" && fastOf(next.spec)).toBe(5);
    expect(fastOf(source.spec)).toBe(9);
  });

  it("builds grids and caps their size", () => {
    const ranges = [
      { path: "/a", label: "a", from: 1, to: 3, step: 1 },
      { path: "/b", label: "b", from: 0.1, to: 0.3, step: 0.1 },
    ];
    expect(comboCount(ranges)).toBe(9);
    expect(gridCombos(ranges).map((c) => c["/b"])).toContain(0.3);
    expect(() => gridCombos([{ path: "/a", label: "a", from: 1, to: 100000, step: 1 }])).toThrow(/limit/);
  });

  it("lays walk-forward windows end to end without overlap", () => {
    const times = Array.from({ length: 1000 }, (_, i) => i);
    const w = walkForwardWindows(times, 4, 0.75);
    expect(w).toHaveLength(4);
    for (const x of w) expect(x.isEnd).toBeLessThan(x.oosStart);
    for (let k = 1; k < w.length; k++) expect(w[k].oosStart).toBe(w[k - 1].oosEnd + 1);
    expect(w.at(-1)!.oosEnd).toBe(999);
  });

  it("runs a walk-forward analysis on out-of-sample data only", async () => {
    const job: BacktestJob = { source, assets: [asset(wave(1200))], config: free, intervalSec: H };
    const sync: Executor = {
      batch: async (j, combos) => combos.map((combo) => ({ combo, metrics: runJob({ ...j, source: applyParams(j.source, combo) }).metrics })),
      run: async (j) => runJob(j),
    };
    const ranges = [{ path: "/entry/long/conditions/0/left/params/period", label: "fast", from: 5, to: 9, step: 2 }];
    const wf = await walkForward(job, ranges, { folds: 3, isRatio: 0.7, metric: "netProfitPct", minTrades: 1 }, sync);
    expect(wf.folds).toHaveLength(3);
    expect(wf.combined.equity[0].time).toBe(wf.folds[0].window.oosStart);
    for (const t of wf.combined.trades) expect(t.entryTime).toBeGreaterThanOrEqual(wf.folds[0].window.oosStart);
    expect(pickBest([], "sharpe", 0)).toBeNull();
  });

  it("flattens every fold but the last, which may end open", async () => {
    const job: BacktestJob = { source, assets: [asset(wave(1200))], config: free, intervalSec: H };
    const sync: Executor = {
      batch: async (j, combos) => combos.map((combo) => ({ combo, metrics: runJob({ ...j, source: applyParams(j.source, combo) }).metrics })),
      run: async (j) => runJob(j),
    };
    const ranges = [{ path: "/entry/long/conditions/0/left/params/period", label: "fast", from: 5, to: 9, step: 2 }];
    const wf = await walkForward(job, ranges, { folds: 3, isRatio: 0.7, metric: "netProfitPct", minTrades: 1 }, sync);
    expect(wf.combined.open.length).toBeLessThanOrEqual(1);
    for (const f of wf.folds.slice(0, -1)) expect(f.outOfSample.openTrades).toBe(0);
  });
});

/** Every number in the metrics (side stats included) is a number, never NaN. */
const noNaN = (m: Metrics) => {
  const walk = (v: unknown, path: string) => {
    if (typeof v === "number") expect(Number.isNaN(v), path).toBe(false);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(m, "metrics");
};

describe("open positions at the end (strategy-23)", () => {
  // Win: buy on bar 0 (fills 100 on bar 1), exit on bar 2 (fills 110 on bar 3).
  const prices = [100, 100, 110, 110, 110, 110, 80, 60];
  const candles = prices.map((p, i) => bar(i, p, p, p, p));
  const closedOnly: Record<number, Order> = { 0: buy, 2: { type: "exit" } };
  // Same, then a second buy on bar 4 (fills 110 on bar 5) that is losing and still open at the end.
  const withOpen: Record<number, Order> = { ...closedOnly, 4: buy };

  it("reports the open position as unrealized and keeps it out of closed-trade stats", () => {
    const base = computeMetrics(runEngine([asset(candles)], scripted(closedOnly), free), H);
    const r = runEngine([asset(candles)], scripted(withOpen), free);
    const m = computeMetrics(r, H);
    expect(r.trades).toHaveLength(1);
    expect(r.open).toHaveLength(1);
    expect(m.openTrades).toBe(1);
    expect(m.openPnl).toBeLessThan(0);
    expect(r.open[0].markPrice).toBe(60);
    expect(r.open[0].pnl).toBeCloseTo(r.open[0].qty * (60 - 110));
    // Closed-trade stats are those of the run without the open position.
    expect(m.trades).toBe(1);
    expect(m.winRate).toBe(base.winRate);
    expect(m.winRate).toBe(100);
    expect(m.profitFactor).toBe(Infinity);
    expect(m.maxConsecutiveLosses).toBe(0);
    expect(m.closedPnl).toBeCloseTo(base.closedPnl);
    // Equity (and net profit) include the open P&L.
    expect(m.netProfit).toBeCloseTo(m.closedPnl + m.openPnl);
    expect(r.equity.at(-1)!.value).toBeCloseTo(10_000 + m.closedPnl + m.openPnl);
  });

  it("exports open positions as status 'open' rows after the closed trades", () => {
    const r = runEngine([asset(candles)], scripted(withOpen), free);
    const lines = tradesToCsv(r.trades, { open: r.open }).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1].split(",")[3]).toBe("closed");
    expect(lines[2].split(",")[3]).toBe("open");
  });
});

describe("zero-trade runs (strategy-25)", () => {
  const never: StrategySpec = {
    ...SPEC_TEMPLATES[0].spec,
    entry: { long: { type: "group", logic: "and", conditions: [{ type: "compare", left: { type: "price", source: "close" }, op: ">", right: { type: "const", value: 1e12 } }] } },
    exit: {},
  };

  it("gives null ratios instead of NaN or Infinity", () => {
    const { metrics: m, result } = runJob({ source: { kind: "rules", spec: never }, assets: [asset(wave(300))], config: free, intervalSec: H });
    expect(result.trades).toHaveLength(0);
    expect(result.open).toHaveLength(0);
    expect(m.trades).toBe(0);
    expect(m.openTrades).toBe(0);
    for (const k of ["winRate", "profitFactor", "avgTradePct", "expectancy", "avgBarsInTrade"] as const) expect(m[k], k).toBeNull();
    for (const side of ["all", "long", "short"] as const) expect(m.sides[side].profitFactor).toBeNull();
    noNaN(m);
    expect(Object.values(m).filter((v) => v === Infinity || v === -Infinity)).toHaveLength(0);
    expect(m.netProfit).toBe(0);
  });
});

describe("All / Long / Short split (strategy-22)", () => {
  it("long and short stats add up to all", () => {
    const spec: StrategySpec = { ...SPEC_TEMPLATES[0].spec, direction: "both" };
    const { metrics: m, result } = runJob({ source: { kind: "rules", spec }, assets: [asset(wave(2000))], config: { ...free, commissionPct: 0.1 }, intervalSec: H });
    const { all, long, short } = m.sides;
    expect(long.trades).toBeGreaterThan(0);
    expect(short.trades).toBeGreaterThan(0);
    expect(long.trades + short.trades).toBe(all.trades);
    expect(all.trades).toBe(result.trades.length);
    expect(long.wins + short.wins).toBe(all.wins);
    expect(long.losses + short.losses).toBe(all.losses);
    expect(long.netProfit + short.netProfit).toBeCloseTo(all.netProfit, 6);
    expect(long.grossProfit + short.grossProfit).toBeCloseTo(all.grossProfit, 6);
    expect(long.fees + short.fees).toBeCloseTo(all.fees, 6);
    expect(m.wins).toBe(all.wins);
    expect(m.winRate).toBeCloseTo((all.wins / all.trades) * 100);
    noNaN(m);
  });
});

describe("trade reasons (strategy-24)", () => {
  it("records the rule that opened and closed each trade", () => {
    const { result } = runJob({ source: { kind: "rules", spec: SPEC_TEMPLATES[0].spec }, assets: [asset(wave(600))], config: free, intervalSec: H });
    const t = result.trades[0];
    expect(t.entryReason).toBe("Long entry: EMA(9) crosses above EMA(21)");
    expect(t.exitReason).toBe("signal");
    expect(t.exitNote).toBe("Long exit: EMA(9) crosses below EMA(21)");
  });

  it("labels stop-loss exits and script reasons", () => {
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 100, 100, 100), bar(2, 100, 101, 90, 95)];
    const r = runEngine([asset(candles)], scripted({ 0: { ...buy, stop: { kind: "pct", value: 5 }, reason: "test entry" } as Order }), free);
    expect(r.trades[0].exitReason).toBe("stop");
    expect(r.trades[0].entryReason).toBe("test entry");
    const csv = tradesToCsv(r.trades).split("\n");
    expect(csv[1]).toContain("Stop loss");
    const s = runJob({
      source: { kind: "script", script: { code: `function onBar(ctx){ if (ctx.index===5) ctx.buy({reason:"dip"}); if (ctx.index===9) ctx.close("done"); }`, params: {} } },
      assets: [asset(wave(20))],
      config: free,
      intervalSec: H,
    });
    expect(s.result.trades[0].entryReason).toBe("Script: dip");
    expect(s.result.trades[0].exitNote).toBe("Script: done");
  });
});

describe("assumptions and CSV (strategy-11, strategy-12)", () => {
  const input = {
    symbols: ["BTCUSDT"],
    interval: "1h",
    capital: 10_000,
    commissionPct: 0.1,
    slippageBps: 2,
    slippageTicks: 1,
    fill: "nextOpen" as const,
    spec: SPEC_TEMPLATES[0].spec,
    requestedBars: 5000,
    maxBars: 200_000,
    bars: 1200,
    first: 1_700_000_000,
    last: 1_700_000_000 + 1199 * H,
    complete: true,
  };

  it("lists every field and warns when history is shorter than requested", () => {
    const a = buildAssumptions(input);
    const keys = a.map((x) => x.key);
    for (const k of ["capital", "sizing", "commission", "slippage", "fill", "intrabar", "requested", "tested", "bars"] as const) expect(keys).toContain(k);
    const bars = a.find((x) => x.key === "bars")!;
    expect(bars.warn).toBe(true);
    expect(bars.value).toMatch(/1,200 of 5,000 requested/);
    expect(a.find((x) => x.key === "tested")!.value).toMatch(/^2023-11-14 22:13 UTC to /);
    expect(historyShortfall(5000, 1200, true)).toBe(true);
    expect(historyShortfall(5000, 5000, false)).toBe(false);
    expect(historyShortfall(0, 1200, true)).toBe(false); // "all history" asked: nothing is missing
    expect(buildAssumptions({ ...input, bars: 5000, complete: false }).find((x) => x.key === "bars")!.warn).toBe(false);
  });

  it("writes the assumptions block and entry/exit reason columns", () => {
    const r = runJob({ source: { kind: "rules", spec: SPEC_TEMPLATES[0].spec }, assets: [asset(wave(800))], config: free, intervalSec: H });
    const assumptions = buildAssumptions(input);
    const lines = tradesToCsv(r.result.trades, { open: r.result.open, assumptions }).split("\n");
    const head = lines.filter((l) => l.startsWith("# "));
    expect(head).toHaveLength(assumptions.length + 1);
    for (const a of assumptions) expect(head.some((l) => l.startsWith(`# ${a.label}: `))).toBe(true);
    const header = lines[head.length];
    expect(header).toBe(CSV_COLUMNS.join(","));
    expect(header).toContain("entry_reason");
    expect(header).toContain("exit_reason");
    expect(lines.length - head.length - 1).toBe(r.result.trades.length + r.result.open.length);
    expect(lines[head.length + 1]).toContain("Long entry: EMA(9) crosses above EMA(21)");
  });
});

describe("templates match the legacy presets (strategy-2)", () => {
  const candles = wave(3000);
  const cfg: EngineConfig = { ...free, commissionPct: 0.1 };

  const compare = (preset: LegacyPreset, legacy: BacktestSettings) => {
    const old = runBacktest(candles, legacy).trades;
    const spec = presetToSpec(preset);
    expect(parseStrategySpec(spec).ok).toBe(true);
    const { result } = runJob({ source: { kind: "rules", spec }, assets: [asset(candles)], config: cfg, intervalSec: H });
    // The legacy engine force-closes at the end; the Lab reports that position as open instead.
    const lastOld = old.at(-1);
    const oldClosed = lastOld?.exitReason === "end" ? old.slice(0, -1) : old;
    expect(old.length).toBeGreaterThan(3);
    expect(result.trades).toHaveLength(oldClosed.length);
    result.trades.forEach((t, k) => {
      const o = oldClosed[k];
      expect({ side: t.side, entryTime: t.entryTime, exitTime: t.exitTime, exitReason: t.exitReason }).toEqual({
        side: o.side,
        entryTime: o.entryTime,
        exitTime: o.exitTime,
        exitReason: o.exitReason,
      });
      expect(t.entryPrice).toBeCloseTo(o.entryPrice, 8);
      expect(t.exitPrice).toBeCloseTo(o.exitPrice, 8);
      // Sizing differs only by the Lab's 1x fee headroom, so returns per trade match.
      expect(t.pnlPct).toBeCloseTo(o.pnlPct, 8);
    });
    if (lastOld?.exitReason === "end") {
      expect(result.open).toHaveLength(1);
      expect(result.open[0].entryTime).toBe(lastOld.entryTime);
      expect(result.open[0].side).toBe(lastOld.side);
    } else expect(result.open).toHaveLength(0);
  };

  for (const t of SPEC_TEMPLATES) {
    it(`${t.spec.name}: same trades as the legacy preset, long only and long/short`, () => {
      const legacy = { ...DEFAULT_BACKTEST, strategy: t.id, feePct: 0.1, bars: 0 };
      compare({ strategy: t.id, params: DEFAULT_PRESET_PARAMS[t.id], direction: "long" } as LegacyPreset, { ...legacy, direction: "long" });
      compare({ strategy: t.id, params: DEFAULT_PRESET_PARAMS[t.id], direction: "both" } as LegacyPreset, { ...legacy, direction: "both" });
      // The built-in template is the long-only preset.
      expect(t.spec).toEqual(presetToSpec({ strategy: t.id, params: DEFAULT_PRESET_PARAMS[t.id], direction: "long" } as LegacyPreset));
    });
  }

  it("matches with stop-loss, take-profit and SMA presets too", () => {
    const params = { type: "sma" as const, fast: 5, slow: 30 };
    compare(
      { strategy: "maCross", params, direction: "both", stopPct: 3, takePct: 6, sizePct: 100 },
      { ...DEFAULT_BACKTEST, strategy: "maCross", maCross: params, direction: "both", feePct: 0.1, stopPct: 3, takePct: 6, bars: 0 },
    );
  });

  it("validates stored presets (AI analyst hand-off, ai-17)", () => {
    const ai = { version: 1, name: "Fast RSI", strategy: "rsiReversion", params: { period: 7, oversold: 25, overbought: 75 }, direction: "both", sizePct: 50, feePct: 0.05, stopPct: 2, takePct: 0 };
    const p = parseLegacyPreset(ai)!;
    expect(p).not.toBeNull();
    const spec = presetToSpec(p);
    expect(spec.name).toBe("Fast RSI");
    expect(spec.direction).toBe("both");
    expect(spec.sizing).toEqual({ type: "percentEquity", value: 50 });
    expect(spec.risk).toEqual({ stopLoss: { type: "percent", value: 2 } });
    expect(parseStrategySpec(spec).ok).toBe(true);
    expect(parseLegacyPreset({ ...ai, strategy: "nope" })).toBeNull();
    expect(parseLegacyPreset({ ...ai, params: { period: "7" } })).toBeNull();
    expect(parseLegacyPreset({ ...ai, direction: "short" })).toBeNull();
  });
});

describe("excursions while held (strategy-26)", () => {
  const sell: Order = { type: "entry", side: "short", sizing: { type: "percentEquity", value: 100 } };

  it("measures best and worst move on held bars only, bounded by the exit", () => {
    // Fills 100 on bar 1; exit decided on bar 2 fills at bar 3's open (108); bar 3's range is after the exit.
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 105, 98, 104), bar(2, 104, 112, 101, 108), bar(3, 108, 130, 90, 100), bar(4, 100, 100, 100, 100)];
    const r = runEngine([asset(candles)], scripted({ 0: buy, 2: { type: "exit" } }), free);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0].mfePct).toBeCloseTo(12);
    expect(r.trades[0].maePct).toBeCloseTo(-2);
  });

  it("does not count the favorable extreme of a bar that hits the stop", () => {
    const stopped: Order = { type: "entry", side: "long", sizing: { type: "percentEquity", value: 100 }, stop: { kind: "pct", value: 5 } };
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 103, 99, 101), bar(2, 101, 120, 90, 110), bar(3, 110, 110, 110, 110)];
    const r = runEngine([asset(candles)], scripted({ 0: stopped }), free);
    expect(r.trades[0].exitReason).toBe("stop");
    expect(r.trades[0].mfePct).toBeCloseTo(3);
    expect(r.trades[0].maePct).toBeCloseTo(-5);
  });

  it("flips the direction for shorts and reports excursions on open positions", () => {
    const candles = [bar(0, 100, 100, 100, 100), bar(1, 100, 104, 97, 99), bar(2, 99, 99, 99, 99), bar(3, 99, 101, 92, 95)];
    const r = runEngine([asset(candles)], scripted({ 0: sell, 1: { type: "exit" }, 2: sell }), free);
    expect(r.trades[0].mfePct).toBeCloseTo(3);
    expect(r.trades[0].maePct).toBeCloseTo(-4);
    // Re-entered short at 99 on bar 3; still open at the end.
    expect(r.open).toHaveLength(1);
    expect(r.open[0].mfePct).toBeCloseTo(((99 - 92) / 99) * 100);
    expect(r.open[0].maePct).toBeCloseTo(((99 - 101) / 99) * 100);
  });

  it("exports duration, excursions and cumulative closed P&L", () => {
    const r = runJob({ source: { kind: "rules", spec: SPEC_TEMPLATES[0].spec }, assets: [asset(wave(800))], config: free, intervalSec: H });
    const lines = tradesToCsv(r.result.trades, { open: r.result.open }).split("\n");
    const cols = lines[0].split(",");
    for (const c of ["duration_sec", "mfe_pct", "mae_pct", "cum_pnl"]) expect(cols).toContain(c);
    const cum = cols.indexOf("cum_pnl");
    const last = lines[r.result.trades.length].split(",");
    expect(Number(last[cum])).toBeCloseTo(r.result.trades.reduce((s, t) => s + t.pnl, 0), 2);
    const dur = cols.indexOf("duration_sec");
    const t0 = r.result.trades[0];
    expect(Number(lines[1].split(",")[dur])).toBe(t0.exitTime - t0.entryTime);
    // A trade can never end further in profit than its best move.
    for (const t of r.result.trades) expect(t.mfePct).toBeGreaterThanOrEqual(Math.max(0, t.pnlPct) - 1e-9);
  });
});
