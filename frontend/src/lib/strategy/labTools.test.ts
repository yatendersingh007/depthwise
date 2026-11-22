import { describe, expect, it } from "vitest";
import type { Candle } from "../types";
import { assumptionsWarning, buildAssumptions } from "./assumptions";
import { compareRows, costsPct, toReturnPct } from "./compare";
import { runEngine, type Trade } from "./engine";
import { runJob } from "./job";
import { computeMetrics } from "./metrics";
import { METRIC_INFO, metricInfo } from "./metricInfo";
import { barsInRange, describeRange, finerInterval, klineWindows, rangeProblem, resolveRange, WARMUP_BARS } from "./range";
import { MAX_SNAPSHOT_BYTES, buildSnapshot, encodeSnapshot, pairsToPoints, parseSnapshot, reportSources } from "./share";
import { SPEC_TEMPLATES } from "./templates";
import { buildLogRows, rowAtTime, scrollToRow, virtualWindow } from "./tradelog";

const H = 3600;
const T0 = 1_700_000_000;
const wave = (n: number, step = H): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const c = 100 + 20 * Math.sin(i / 15) + i * 0.05;
    const o = 100 + 20 * Math.sin((i - 1) / 15) + (i - 1) * 0.05;
    return { time: T0 + i * step, open: o, high: Math.max(o, c) + 0.5, low: Math.min(o, c) - 0.5, close: c, volume: 1 };
  });
const cfg = { capital: 10_000, commissionPct: 0.1, slippageBps: 2, slippageTicks: 0, fill: "nextOpen" as const };

describe("test ranges (strategy-31)", () => {
  const now = 1_800_000_000;

  it("resolves day presets and custom dates to the same kind of range", () => {
    expect(resolveRange({ range: "30d", from: null, to: null }, now)).toEqual({ start: now - 30 * 86400, end: now });
    expect(resolveRange({ range: "custom", from: now - 30 * 86400, to: now }, now)).toEqual({ start: now - 30 * 86400, end: now });
    expect(resolveRange({ range: "custom", from: now - 100, to: now + 1000 }, now)).toEqual({ start: now - 100, end: now });
    expect(resolveRange({ range: "bars", from: null, to: null }, now)).toBeNull();
    expect(resolveRange({ range: "all", from: null, to: null }, now)).toBeNull();
  });

  it("validates custom ranges", () => {
    expect(rangeProblem({ range: "custom", from: null, to: null }, now)).toMatch(/start date/);
    expect(rangeProblem({ range: "custom", from: now, to: now - 10 }, now)).toMatch(/before it ends/);
    expect(rangeProblem({ range: "custom", from: now + 10, to: null }, now)).toMatch(/future/);
    expect(rangeProblem({ range: "custom", from: now - 10, to: null }, now)).toBeNull();
    expect(rangeProblem({ range: "7d", from: null, to: null }, now)).toBeNull();
  });

  it("describes the range for the Assumptions card", () => {
    const r = resolveRange({ range: "90d", from: null, to: null }, now)!;
    expect(describeRange({ range: "90d", from: null, to: null }, r, 0, 200_000)).toMatch(/^Past 90 days: \d{4}-\d\d-\d\d to .*warm up/);
    expect(describeRange({ range: "bars", from: null, to: null }, null, 5000, 200_000)).toBe("Last 5,000 bars per symbol");
    expect(describeRange({ range: "all", from: null, to: null }, null, 5000, 200_000)).toMatch(/All available history/);
    expect(barsInRange({ start: 0, end: 86400 * 30 - 1 }, "1h")).toBe(720);
    expect(WARMUP_BARS).toBeGreaterThan(0);
  });

  it("pages a range forward without gaps or overlap", () => {
    const w = klineWindows(1000, 1000 + 12_000 * 60 - 1, 60, 5000);
    expect(w).toHaveLength(3);
    expect(w[0].start).toBe(1000);
    for (let k = 1; k < w.length; k++) expect(w[k].start).toBe(w[k - 1].end + 1);
    expect(w.at(-1)!.end).toBe(1000 + 12_000 * 60 - 1);
    expect(klineWindows(10, 5, 60, 10)).toEqual([]);
  });

  it("picks the finest interval that fits for intrabar precision", () => {
    const day = 86400;
    expect(finerInterval("1h", 30 * day, 150_000)).toBe("1m");
    expect(finerInterval("1h", 400 * day, 150_000)).toBe("5m");
    expect(finerInterval("1d", 3000 * day, 150_000)).toBe("30m");
    expect(finerInterval("1m", day, 150_000)).toBeNull();
    expect(finerInterval("3m", day, 150_000)).toBe("1m");
  });

  it("runs a day preset and the same custom dates identically", () => {
    const candles = wave(2000);
    const end = candles.at(-1)!.time;
    const preset = resolveRange({ range: "30d", from: null, to: null }, end)!;
    const custom = resolveRange({ range: "custom", from: end - 30 * 86400, to: end }, end)!;
    const job = (start: number) =>
      runJob({ source: { kind: "rules", spec: SPEC_TEMPLATES[0].spec }, assets: [{ symbol: "X", candles, tickSize: 0.01 }], config: { ...cfg, startTime: start }, intervalSec: H });
    const a = job(preset.start);
    const b = job(custom.start);
    expect(a.result.trades).toEqual(b.result.trades);
    expect(a.metrics.netProfit).toBe(b.metrics.netProfit);
    expect(a.result.equity[0].time).toBeGreaterThanOrEqual(preset.start);
  });
});

describe("assumptions for the new settings", () => {
  const input = {
    symbols: ["BTCUSDT"],
    interval: "1h",
    capital: 10_000,
    commissionPct: 0.05,
    slippageBps: 2,
    slippageTicks: 1,
    fill: "nextOpen" as const,
    spec: SPEC_TEMPLATES[0].spec,
    requestedBars: 0,
    maxBars: 200_000,
    bars: 5000,
    first: T0,
    last: T0 + 4999 * H,
    complete: false,
  };

  it("states leverage, pyramiding, maker/taker, funding, intrabar and range", () => {
    const a = buildAssumptions({
      ...input,
      makerFeePct: 0.02,
      leverage: 5,
      pyramiding: 2,
      funding: { ratePct: 0.01, source: "history" },
      intrabarInterval: "5m",
      rangeText: "Past 30 days: x",
    });
    const by = (k: string) => a.find((x) => x.key === k)!;
    expect(by("leverage").value).toMatch(/^5x/);
    expect(by("leverage").warn).toBe(true);
    expect(by("pyramiding").value).toMatch(/Up to 2 extra entries/);
    expect(by("commission").value).toMatch(/Taker 0.05%.*maker 0.02%/);
    expect(by("funding").value).toMatch(/settled funding rates/);
    expect(by("intrabar").value).toMatch(/5m candles/);
    expect(by("requested").value).toBe("Past 30 days: x");
    expect(assumptionsWarning(a)).toBe("Leveraged");
  });

  it("keeps the defaults plain and flags missing data", () => {
    const a = buildAssumptions(input);
    expect(a.find((x) => x.key === "leverage")!.value).toMatch(/^1x/);
    expect(a.find((x) => x.key === "pyramiding")!.value).toMatch(/^Off/);
    expect(a.some((x) => x.key === "funding")).toBe(false);
    expect(assumptionsWarning(a)).toBeNull();
    const b = buildAssumptions({ ...input, funding: { ratePct: 0.01, source: "unavailable" }, intrabarRequested: true, intrabarInterval: null });
    expect(b.find((x) => x.key === "funding")!.warn).toBe(true);
    expect(b.find((x) => x.key === "intrabar")!.warn).toBe(true);
    expect(assumptionsWarning(b)).toBe("2 things to check");
  });
});

describe("metric info tips (strategy-30)", () => {
  it("has one sentence per metric", () => {
    for (const [label, text] of Object.entries(METRIC_INFO)) {
      expect(text.length, label).toBeGreaterThan(20);
      expect(text.trim().endsWith("."), label).toBe(true);
    }
    expect(metricInfo("Sharpe")).toMatch(/volatility/);
    expect(metricInfo("Nope")).toBeUndefined();
  });
});

describe("pin and compare (strategy-35)", () => {
  const run = (spec = SPEC_TEMPLATES[0].spec, capital = 10_000) =>
    runJob({ source: { kind: "rules", spec }, assets: [{ symbol: "X", candles: wave(1500), tickSize: 0.01 }], config: { ...cfg, capital }, intervalSec: H });

  it("diffs metrics and says which run did better", () => {
    const a = run(SPEC_TEMPLATES[0].spec);
    const b = run(SPEC_TEMPLATES[1].spec);
    const rows = compareRows(a.metrics, b.metrics, 10_000, 10_000);
    const net = rows.find((r) => r.key === "netProfitPct")!;
    expect(net.diff).toBeCloseTo(b.metrics.netProfitPct - a.metrics.netProfitPct);
    expect(net.better).toBe(b.metrics.netProfitPct > a.metrics.netProfitPct ? "b" : "a");
    const dd = rows.find((r) => r.key === "maxDrawdownPct")!;
    if (dd.a !== dd.b) expect(dd.better).toBe(dd.b! < dd.a! ? "b" : "a");
    expect(rows.find((r) => r.key === "trades")!.better).toBeNull();
    const same = compareRows(a.metrics, a.metrics, 10_000, 10_000);
    expect(same.every((r) => r.better === null && (r.diff === null || r.diff === 0))).toBe(true);
  });

  it("compares costs and equity as percent of each run's own capital", () => {
    const a = run(SPEC_TEMPLATES[0].spec, 10_000);
    const b = run(SPEC_TEMPLATES[0].spec, 50_000);
    expect(costsPct(a.metrics, 10_000)).toBeCloseTo(costsPct(b.metrics, 50_000)!, 6);
    const pa = toReturnPct(a.result.equity, 10_000);
    const pb = toReturnPct(b.result.equity, 50_000);
    expect(pa.at(-1)!.value).toBeCloseTo(pb.at(-1)!.value, 6);
  });
});

describe("virtual trade list (strategy-29)", () => {
  it("renders only the rows in view plus overscan, with spacers for the rest", () => {
    const w = virtualWindow(3000, 300, 30, 20_000, 5);
    expect(w.start).toBe(95);
    expect(w.end).toBe(100 + 11 + 5);
    expect(w.before).toBe(95 * 30);
    expect(w.before + (w.end - w.start) * 30 + w.after).toBe(20_000 * 30);
    expect(virtualWindow(0, 300, 30, 3)).toEqual({ start: 0, end: 3, before: 0, after: 0 });
    expect(virtualWindow(0, 300, 30, 0)).toEqual({ start: 0, end: 0, before: 0, after: 0 });
    const bottom = virtualWindow(20_000 * 30, 300, 30, 20_000, 5);
    expect(bottom.end).toBe(20_000);
  });

  it("scrolls just enough to show a row", () => {
    expect(scrollToRow(9, 0, 300, 30)).toBe(0);
    expect(scrollToRow(10, 0, 300, 30)).toBe(30);
    expect(scrollToRow(100, 0, 300, 30)).toBe(101 * 30 - 300);
    expect(scrollToRow(5, 1000, 300, 30)).toBe(150);
    expect(scrollToRow(100, 0, 300, 30, 30)).toBe(101 * 30 - 270);
  });
});

describe("equity curve lookup (strategy-28)", () => {
  const trade = (entry: number, exit: number, pnl: number): Trade => ({
    symbol: "X",
    side: "long",
    entryTime: entry,
    entryPrice: 100,
    exitTime: exit,
    exitPrice: 101,
    exitReason: "signal",
    entryReason: "Long entry",
    qty: 1,
    pnl,
    pnlPct: pnl,
    fees: 0,
    bars: 1,
    mfePct: 1,
    maePct: 0,
  });
  const rows = buildLogRows([trade(10, 20, 1), trade(30, 40, -1)], [
    { symbol: "X", side: "long", entryTime: 50, entryPrice: 1, entryReason: "", qty: 1, markTime: 60, markPrice: 1, pnl: 0, pnlPct: 0, fees: 0, bars: 1, mfePct: 0, maePct: 0 },
  ]);

  it("finds the trade held at a time, else the last one closed", () => {
    expect(rowAtTime(rows, 5)).toBeNull();
    expect(rowAtTime(rows, 15)!.n).toBe(1);
    expect(rowAtTime(rows, 25)!.n).toBe(1);
    expect(rowAtTime(rows, 35)!.n).toBe(2);
    expect(rowAtTime(rows, 45)!.n).toBe(2);
    expect(rowAtTime(rows, 55)!.open).toBe(true);
  });
});

describe("shared report snapshots (strategy-37)", () => {
  const out = runJob({ source: { kind: "rules", spec: SPEC_TEMPLATES[0].spec }, assets: [{ symbol: "BTCUSDT", candles: wave(6000), tickSize: 0.01 }], config: cfg, intervalSec: H });
  const input = {
    title: "EMA cross",
    kind: "rules" as const,
    description: "test",
    symbols: ["BTCUSDT"],
    interval: "1H",
    assumptions: buildAssumptions({
      symbols: ["BTCUSDT"],
      interval: "1H",
      capital: 10_000,
      commissionPct: 0.1,
      slippageBps: 2,
      slippageTicks: 0,
      fill: "nextOpen",
      spec: SPEC_TEMPLATES[0].spec,
      requestedBars: 5000,
      maxBars: 200_000,
      bars: 6000,
      first: T0,
      last: T0 + 5999 * H,
      complete: false,
    }),
    metrics: out.metrics,
    capital: 10_000,
    equity: out.result.equity,
    benchmark: out.result.benchmark,
    trades: out.result.trades,
    open: out.result.open,
    now: 1_800_000_000,
  };

  it("round-trips through JSON", () => {
    const { snapshot, json } = buildSnapshot(input);
    expect(json.length).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
    expect(snapshot.equity.length).toBeLessThanOrEqual(601);
    expect(snapshot.equity.at(-1)![0]).toBe(out.result.equity.at(-1)!.time);
    const back = parseSnapshot(JSON.parse(json));
    expect(back).not.toBeNull();
    expect(back!.trades).toHaveLength(out.result.trades.length);
    expect(back!.metrics.netProfit).toBeCloseTo(out.metrics.netProfit, 4);
    expect(back!.monthly.length).toBeGreaterThan(0);
    expect(pairsToPoints(back!.equity)[0]).toEqual({ time: back!.equity[0][0], value: back!.equity[0][1] });
  });

  it("keeps a profit factor of 'no losses'", () => {
    const m = { ...out.metrics, profitFactor: Infinity, sides: { ...out.metrics.sides, all: { ...out.metrics.sides.all, profitFactor: Infinity } } };
    const { json } = buildSnapshot({ ...input, metrics: m });
    const back = parseSnapshot(JSON.parse(json))!;
    expect(back.metrics.profitFactor).toBe(Infinity);
    expect(back.metrics.sides.all.profitFactor).toBe(Infinity);
  });

  it("drops the oldest trades when the report would be too large", () => {
    const many = Array.from({ length: 6000 }, (_, i) => ({ ...out.result.trades[0], entryTime: T0 + i * 10, exitTime: T0 + i * 10 + 5, entryReason: "x".repeat(120) }));
    const { snapshot, json } = buildSnapshot({ ...input, trades: many });
    expect(json.length).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
    expect(snapshot.trades.length).toBeLessThan(many.length);
    expect(snapshot.totalTrades).toBe(6000);
    expect(snapshot.trades.at(-1)!.entryTime).toBe(many.at(-1)!.entryTime);
  });

  it("rejects things that are not reports and drops bad rows", () => {
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot({ v: 2 })).toBeNull();
    const { snapshot } = buildSnapshot(input);
    const raw = JSON.parse(encodeSnapshot(snapshot));
    expect(parseSnapshot({ ...raw, metrics: { ...raw.metrics, netProfit: "lots" } })).toBeNull();
    const back = parseSnapshot({ ...raw, trades: [...raw.trades, { side: "up" }, 7] })!;
    expect(back.trades).toHaveLength(raw.trades.length);
  });

  it("freezes the market-data credit of the venues it read", () => {
    const { snapshot, json } = buildSnapshot({ ...input, symbols: ["BTCUSDT", "BINANCE:ETHUSDT.P"] });
    expect(snapshot.sources).toEqual([{ id: "binance", text: "Binance public market data", url: expect.stringMatching(/^https:\/\/developers\.binance\.com\//) }]);
    expect(reportSources(parseSnapshot(JSON.parse(json))!)).toEqual(snapshot.sources);
  });

  it("credits older reports from their symbols, and never keeps unsafe links", () => {
    const { snapshot } = buildSnapshot(input);
    const raw = JSON.parse(encodeSnapshot(snapshot));
    delete raw.sources;
    const old = parseSnapshot(raw)!;
    expect(old.sources).toBeUndefined();
    expect(reportSources(old).map((s) => s.text)).toEqual(["Binance public market data"]);
    const hostile = parseSnapshot({ ...raw, sources: [{ id: "x", text: "Click", url: "javascript:alert(1)" }, { id: "", text: "no id" }, 5] })!;
    expect(hostile.sources).toEqual([{ id: "x", text: "Click", url: "" }]);
  });
});

describe("liquidations reach the metrics", () => {
  it("counts them", () => {
    const candles: Candle[] = [
      { time: T0, open: 100, high: 100, low: 100, close: 100, volume: 1 },
      { time: T0 + H, open: 100, high: 100, low: 100, close: 100, volume: 1 },
      { time: T0 + 2 * H, open: 100, high: 100, low: 50, close: 60, volume: 1 },
    ];
    const r = runEngine([{ symbol: "X", candles, tickSize: 0.01 }], { onBar: ({ index }) => (index === 0 ? { type: "entry", side: "long", sizing: { type: "percentEquity", value: 100 } } : null) }, { ...cfg, leverage: 10 });
    expect(computeMetrics(r, H).liquidations).toBe(1);
  });
});
