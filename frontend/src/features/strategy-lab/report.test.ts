import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildAssumptions } from "@/lib/strategy/assumptions";
import type { Order, Strategy } from "@/lib/strategy/engine";
import { runEngine } from "@/lib/strategy/engine";
import { runJob } from "@/lib/strategy/job";
import { computeMetrics } from "@/lib/strategy/metrics";
import type { StrategySpec } from "@/lib/strategy/spec";
import { SPEC_TEMPLATES } from "@/lib/strategy/templates";
import type { Candle } from "@/lib/types";
import { tradeJumpRange } from "./markers";
import { inUnit } from "./ResultChart";
import { AssumptionsCard, EmptyRun, StatsGrid, TradesTable, profitFactorText } from "./Report";
import { getLabState, openInStrategyLab, openPresetInLab } from "./store";

const H = 3600;
const bar = (i: number, p: number): Candle => ({ time: 1_700_000_000 + i * H, open: p, high: p + 0.5, low: p - 0.5, close: p, volume: 1 });
const wave = (n: number) => Array.from({ length: n }, (_, i) => bar(i, 100 + 20 * Math.sin(i / 15) + i * 0.05));
const config = { capital: 10_000, commissionPct: 0.1, slippageBps: 0, slippageTicks: 0, fill: "nextOpen" as const };
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("Strategy Lab report rendering", () => {
  it("a never-firing rule renders the empty state and no NaN/Infinity (strategy-25)", () => {
    const never: StrategySpec = {
      ...SPEC_TEMPLATES[0].spec,
      entry: { long: { type: "group", logic: "and", conditions: [{ type: "compare", left: { type: "price", source: "close" }, op: ">", right: { type: "const", value: 1e12 } }] } },
      exit: {},
    };
    const { metrics, result } = runJob({ source: { kind: "rules", spec: never }, assets: [{ symbol: "X", candles: wave(300), tickSize: 0.01 }], config, intervalSec: H });
    expect(metrics.trades + metrics.openTrades).toBe(0);
    const empty = html(createElement(EmptyRun));
    expect(empty).toContain("No trades in this range");
    // Even if the scorecard were shown, nothing would read NaN or Infinity.
    for (const compact of [false, true]) {
      const out = html(createElement(StatsGrid, { m: metrics, compact }));
      expect(out).not.toMatch(/NaN|Infinity|∞/);
    }
    expect(html(createElement(TradesTable, { trades: result.trades, open: result.open, fileName: "x.csv", multi: false }))).toContain("No trades in this range");
  });

  it("shows win rate as n/N, fees in the headline and an open position row (strategy-17, strategy-23)", () => {
    const candles = [100, 100, 110, 110, 110, 110, 80, 60].map((p, i) => ({ ...bar(i, p), high: p, low: p }));
    const buy: Order = { type: "entry", side: "long", sizing: { type: "percentEquity", value: 100 }, reason: "test buy" };
    const orders: Record<number, Order> = { 0: buy, 2: { type: "exit", reason: "test sell" }, 4: buy };
    const strategy: Strategy = { onBar: ({ index }) => orders[index] ?? null };
    const r = runEngine([{ symbol: "X", candles, tickSize: 0.01 }], strategy, config);
    const m = computeMetrics(r, H);
    const compact = html(createElement(StatsGrid, { m, compact: true }));
    expect(compact).toContain("1/1");
    expect(compact).toContain("Fees paid");
    expect(compact).toContain("1 open");
    expect(profitFactorText(m.profitFactor)).toBe("No losses");
    const table = html(createElement(TradesTable, { trades: r.trades, open: r.open, fileName: "x.csv", multi: false, selected: { key: `X:long:${r.open[0].entryTime}`, from: "chart" } }));
    expect(table).toContain("Open (marked at last close)");
    expect(table).toContain("test buy");
    expect(table).toContain("test sell");
    expect(table).toMatch(/aria-pressed="true"/);
  });

  it("renders every assumption and flags short history (strategy-11, strategy-12)", () => {
    const items = buildAssumptions({
      symbols: ["BTCUSDT"],
      interval: "1h",
      ...config,
      spec: SPEC_TEMPLATES[0].spec,
      requestedBars: 5000,
      maxBars: 200_000,
      bars: 900,
      first: 1_700_000_000,
      last: 1_700_000_000 + 899 * H,
      complete: true,
    });
    const out = html(createElement(AssumptionsCard, { items }));
    for (const a of items) expect(out).toContain(a.label);
    expect(out).toContain("Less history than requested");
  });

  it("opens an AI analyst preset in the rule builder (ai-17)", () => {
    const ok = openPresetInLab({
      version: 1,
      name: "AI MACD",
      strategy: "macdCross",
      params: { fast: 8, slow: 21, signal: 5 },
      direction: "both",
      sizePct: 100,
      feePct: 0.05,
      stopPct: 0,
      takePct: 4,
    });
    expect(ok).toBe(true);
    const { prefs } = getLabState();
    expect(prefs.mode).toBe("rules");
    expect(prefs.spec.name).toBe("AI MACD");
    expect(prefs.spec.direction).toBe("both");
    expect(prefs.spec.risk.takeProfit).toEqual({ type: "percent", value: 4 });
    expect(prefs.settings.commissionPct).toBe(0.05);
    expect(openPresetInLab({ strategy: "unknown" })).toBe(false);
    expect(getLabState().prefs.spec.name).toBe("AI MACD");
    // One-call hand-off: opens the dock tab only for a valid preset.
    const opened: string[] = [];
    expect(openInStrategyLab({ strategy: "unknown" }, (id) => opened.push(id))).toBe(false);
    expect(opened).toEqual([]);
    expect(openInStrategyLab({ strategy: "rsiReversion", params: { period: 7, oversold: 25, overbought: 75 }, direction: "long" }, (id) => opened.push(id))).toBe(true);
    expect(opened).toEqual(["strategy-lab"]);
    expect(getLabState().prefs.mode).toBe("rules");
  });

  it("converts equity to percent return for the chart toggle (strategy-19)", () => {
    const pts = [
      { time: 1, value: 10_000 },
      { time: 2, value: 11_000 },
    ];
    expect(inUnit(pts, 10_000, "amount")).toBe(pts);
    const [a, b] = inUnit(pts, 10_000, "percent").map((p) => p.value);
    expect(a).toBe(0);
    expect(b).toBeCloseTo(10, 10);
  });

  it("trade log has sortable headers, a column chooser and the new columns (strategy-26)", () => {
    const { result } = runJob({ source: { kind: "rules", spec: SPEC_TEMPLATES[0].spec }, assets: [{ symbol: "X", candles: wave(600), tickSize: 0.01 }], config, intervalSec: H });
    const base = { trades: result.trades, open: result.open, fileName: "x.csv", multi: false };
    const out = html(createElement(TradesTable, base));
    expect(out).toContain('aria-label="Sort by profit or loss (unrealized if open)"');
    expect(out).toContain("Held");
    expect(out).toContain("Cum. P&amp;L");
    expect(out).toContain("Trade log columns");
    expect(out).not.toContain("Sort by best move while held");
    expect(out).not.toMatch(/NaN|Infinity/);
    // Every column shown: excursions and fees appear; nothing reads NaN.
    const all = html(createElement(TradesTable, { ...base, hiddenColumns: [] }));
    expect(all).toContain("Sort by best move while held");
    expect(all).toContain("Sort by worst move while held");
    expect(all).toContain("Sort by commission paid");
    expect(all).not.toMatch(/NaN|Infinity/);
    // Hiding P&L drops its header.
    expect(html(createElement(TradesTable, { ...base, hiddenColumns: ["pnl"] }))).not.toContain("Sort by profit or loss (unrealized if open)");
  });

  it("scrolls the price chart to a trade picked in the log, keeping the zoom (strategy-26)", () => {
    const candles = Array.from({ length: 500 }, (_, i) => ({ time: 1_700_000_000 + i * H }));
    const at = (i: number) => 1_700_000_000 + i * H;
    // Fits: centred on the trade, same width.
    const r = tradeJumpRange(candles, at(200), at(210), { from: 400, to: 500 })!;
    expect(r.to - r.from).toBe(100);
    expect((r.from + r.to) / 2).toBe(205);
    // Longer than the view: the entry sits near the left edge.
    const long = tradeJumpRange(candles, at(100), at(300), { from: 0, to: 100 })!;
    expect(long.from).toBeLessThan(100);
    expect(long.from).toBeGreaterThan(80);
    // Before the loaded candles: nothing to scroll to.
    expect(tradeJumpRange(candles, at(-5), at(3), null)).toBeNull();
    expect(tradeJumpRange([], at(1), at(3), null)).toBeNull();
  });
});
