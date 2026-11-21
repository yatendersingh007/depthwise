import { describe, expect, it } from "vitest";
import type { Candle } from "../../lib/types";
import {
  clipLine,
  ellipseRadius,
  fibExtensionPrice,
  fibPrice,
  fibTimeZones,
  gannPoints,
  logicalToTime,
  pitchfork,
  plannerFigures,
  pointInPolygon,
  polylineDist,
  positionOutcome,
  positionStats,
  priceOnLine,
  riskAmount,
  riskQty,
  segmentDist,
  shiftAnchors,
  simplifyPath,
  snapPrice,
  snapToOhlc,
  ticksBetween,
  timeToLogical,
} from "./geometry";
import { dragHandle } from "./hit";
import { normalizeDrawing, normalizeMap, type Drawing } from "./model";

const bar = (time: number, o: number, h: number, l: number, c: number): Candle => ({ time, open: o, high: h, low: l, close: c, volume: 1 });
/** Hourly bars starting at t=3600, prices given as [open, high, low, close]. */
const bars = (...ohlc: [number, number, number, number][]) => ohlc.map(([o, h, l, c], i) => bar(3600 * (i + 1), o, h, l, c));

describe("distances and shapes", () => {
  it("measures the distance to a segment, clamped to its ends", () => {
    expect(segmentDist({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 3 })).toBe(3);
    expect(segmentDist({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 13, y: 4 })).toBe(5);
    expect(segmentDist({ x: 2, y: 2 }, { x: 2, y: 2 }, { x: 5, y: 6 })).toBe(5);
  });

  it("measures the distance to a polyline", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ];
    expect(polylineDist(pts, { x: 12, y: 5 })).toBe(2);
    expect(polylineDist([{ x: 1, y: 1 }], { x: 4, y: 5 })).toBe(5);
  });

  it("tests points against a polygon and an ellipse", () => {
    const tri = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
    ];
    expect(pointInPolygon({ x: 2, y: 2 }, tri)).toBe(true);
    expect(pointInPolygon({ x: 8, y: 8 }, tri)).toBe(false);
    expect(ellipseRadius({ x: 0, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 5 })).toBe(0);
    expect(ellipseRadius({ x: 0, y: 0 }, { x: 20, y: 10 }, { x: 20, y: 5 })).toBeCloseTo(1);
    expect(ellipseRadius({ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 0, y: 5 })).toBe(Infinity);
  });
});

describe("clipLine", () => {
  const a = { x: 10, y: 10 };
  const b = { x: 20, y: 20 };

  it("keeps a segment inside the box as is", () => {
    expect(clipLine(a, b, 100, 100, false, false)).toEqual([a, b]);
  });

  it("extends forward (ray) and both ways (extended line) to the box edge plus margin", () => {
    const [p, q] = clipLine(a, b, 100, 50, false, true)!;
    expect(p).toEqual(a);
    expect(q.y).toBeCloseTo(52);
    const [r] = clipLine(a, b, 100, 50, true, true)!;
    expect(r.x).toBeCloseTo(-2);
  });

  it("returns null when the line misses the box or is degenerate", () => {
    expect(clipLine({ x: 200, y: 0 }, { x: 200, y: 10 }, 100, 100, true, true)).toBeNull();
    expect(clipLine(a, a, 100, 100, true, true)).toBeNull();
  });

  it("handles horizontal and vertical lines", () => {
    const [p, q] = clipLine({ x: 50, y: 30 }, { x: 60, y: 30 }, 100, 100, true, true)!;
    expect([p.x, q.x, p.y, q.y]).toEqual([-2, 102, 30, 30]);
  });
});

describe("simplifyPath", () => {
  it("drops points that sit on a straight run and keeps the corners", () => {
    const pts = [0, 1, 2, 3, 4, 5].map((x) => ({ x, y: 0 })).concat([{ x: 5, y: 5 }]);
    expect(simplifyPath(pts, 0.5)).toEqual([
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 5, y: 5 },
    ]);
  });

  it("keeps extra fields and short paths untouched", () => {
    const pts = [
      { x: 0, y: 0, a: 1 },
      { x: 1, y: 1, a: 2 },
    ];
    expect(simplifyPath(pts, 1)).toEqual(pts);
  });
});

describe("time and logical index", () => {
  const candles = bars([1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1]);

  it("interpolates between bars and extrapolates past the ends", () => {
    expect(timeToLogical(candles, 3600, 3600 * 2.5)).toBe(1.5);
    expect(timeToLogical(candles, 3600, 0)).toBe(-1);
    expect(timeToLogical(candles, 3600, 3600 * 5)).toBe(4);
    expect(timeToLogical([], 3600, 0)).toBeNull();
  });

  it("round-trips logical indices to times", () => {
    for (const l of [-2, 0, 0.25, 1, 1.5, 2, 3.75]) expect(timeToLogical(candles, 3600, logicalToTime(candles, 3600, l)!)).toBeCloseTo(l);
  });

  it("finds the price on a line at a bar", () => {
    const a = { time: 3600, price: 100 };
    const b = { time: 3600 * 3, price: 120 };
    expect(priceOnLine(candles, 3600, a, b, 1)).toBe(110);
    expect(priceOnLine(candles, 3600, a, b, 4)).toBe(140);
  });

  it("shifts anchors by bars and price", () => {
    expect(shiftAnchors([{ time: 3600, price: 10 }], candles, 3600, 2, 5)).toEqual([{ time: 3600 * 3, price: 15 }]);
    expect(shiftAnchors([{ time: 3600 * 1.5, price: 10 }], candles, 3600, 0, -1)).toEqual([{ time: 3600 * 1.5, price: 9 }]);
  });
});

describe("snap", () => {
  it("snaps to the nearest open, high, low or close", () => {
    const c = bar(0, 10, 15, 8, 12);
    expect(snapToOhlc(c, 14.2)).toBe(15);
    expect(snapToOhlc(c, 11.4)).toBe(12);
    expect(snapToOhlc(c, 9.5)).toBe(10);
    expect(snapToOhlc(c, 1)).toBe(8);
  });

  it("hard always snaps, soft only within the tolerance, off never", () => {
    const c = bar(0, 10, 15, 8, 12);
    // Tolerance N = 0.5 (price units for a few px): 14.7 is 0.3 from the high, 14 is 1.0 (2N) away.
    expect(snapPrice(c, 14.7, "soft", 0.5)).toBe(15);
    expect(snapPrice(c, 14, "soft", 0.5)).toBe(14);
    // +Indicators: an indicator value nearer than any OHLC price wins; soft still needs it in reach.
    expect(snapPrice(c, 13.4, "hard", 0.5, [13.5, NaN])).toBe(13.5);
    expect(snapPrice(c, 13.4, "soft", 0.05, [13.5])).toBe(13.4);
    expect(snapPrice(c, 13.4, "off", 0.5, [13.4])).toBe(13.4);
    expect(snapPrice(c, 14, "hard", 0.5)).toBe(15);
    expect(snapPrice(c, 14.7, "off", 0.5)).toBe(14.7);
  });
});

describe("zero-height drawings", () => {
  it("puts every Fib level on the same price when both anchors share it", () => {
    const a = { time: 0, price: 100 };
    const b = { time: 5, price: 100 };
    for (const level of [0, 0.236, 0.5, 1, 1.618]) expect(fibPrice(a, b, level)).toBe(100);
    expect(fibExtensionPrice(a, b, { time: 6, price: 90 }, 1.618)).toBe(90);
  });
});

describe("Fibonacci, Gann and pitchfork", () => {
  const a = { time: 0, price: 100 };
  const b = { time: 1, price: 200 };

  it("places retracement levels from the end back to the start", () => {
    expect(fibPrice(a, b, 0)).toBe(200);
    expect(fibPrice(a, b, 1)).toBe(100);
    expect(fibPrice(a, b, 0.5)).toBe(150);
    expect(fibPrice(a, b, 0.618)).toBeCloseTo(138.2);
  });

  it("projects extensions from the third point", () => {
    const c = { time: 2, price: 150 };
    expect(fibExtensionPrice(a, b, c, 1)).toBe(250);
    expect(fibExtensionPrice(a, b, c, 1.618)).toBeCloseTo(311.8);
  });

  it("spaces time zones by the Fibonacci sequence", () => {
    expect(fibTimeZones(10, 12).slice(0, 7)).toEqual([10, 12, 14, 16, 20, 26, 36]);
    expect(fibTimeZones(5, 5)).toEqual([5]);
  });

  it("puts the 1x1 Gann ray through the second point", () => {
    const rays = gannPoints({ x: 0, y: 100 }, { x: 40, y: 60 });
    expect(rays.find((r) => r.label === "1×1")!.to).toEqual({ x: 40, y: 60 });
    expect(rays.find((r) => r.label === "1×2")!.to).toEqual({ x: 40, y: 80 });
    expect(rays.find((r) => r.label === "2×1")!.to).toEqual({ x: 20, y: 60 });
  });

  it("aims the pitchfork median at the middle of the reaction points", () => {
    const f = pitchfork({ x: 0, y: 50 }, { x: 10, y: 0 }, { x: 10, y: 40 });
    expect(f.mid).toEqual({ x: 10, y: 20 });
    expect(f.upper[1]).toEqual({ x: 20, y: -30 });
    expect(f.lower[1]).toEqual({ x: 20, y: 10 });
  });
});

describe("position tool", () => {
  it("computes reward, risk and R:R for a long and a short", () => {
    const long = positionStats("long", 100, 110, 95, 2);
    expect(long).toMatchObject({ reward: 10, risk: 5, rr: 2, rewardPct: 10, riskPct: 5, targetPnl: 20, stopPnl: -10 });
    const short = positionStats("short", 100, 90, 104, 1);
    expect(short.rr).toBeCloseTo(2.5);
    expect(short.targetPnl).toBe(10);
    expect(positionStats("long", 100, 90, 95, 1).rr).toBeNull();
  });

  it("reports which level the bars hit first", () => {
    const candles = bars([100, 101, 99, 100], [100, 108, 99, 107], [107, 111, 106, 110], [110, 112, 90, 95]);
    expect(positionOutcome(candles, "long", 3600, 3600 * 4, 110, 95)).toEqual({ status: "target", time: 3600 * 3, price: 110 });
    expect(positionOutcome(candles, "short", 3600, 3600 * 4, 90, 108)).toEqual({ status: "stop", time: 3600 * 2, price: 108 });
    expect(positionOutcome(candles, "long", 3600, 3600 * 2, 120, 90)).toEqual({ status: "open", time: 3600 * 2, price: 107 });
    expect(positionOutcome(candles, "long", 3600 * 9, 3600 * 10, 120, 90).status).toBe("pending");
  });

  it("counts a bar touching both levels as the stop", () => {
    const candles = bars([100, 120, 80, 100]);
    expect(positionOutcome(candles, "long", 3600, 3600, 110, 90).status).toBe("stop");
  });
});

describe("trade planner sizing", () => {
  it("sizes the spec case: 10,000 account, 1% risk, long 100 / SL 95 / TP 110", () => {
    const f = plannerFigures("long", 100, 110, 95, { sizing: { account: 10_000, risk: 1, mode: "pct" }, tick: 0.01 });
    expect(f.qty).toBe(20);
    expect(f.riskMoney).toBe(100);
    expect(f.rewardMoney).toBe(200);
    expect(f.rr?.toFixed(2)).toBe("2.00");
    expect(f.sized).toBe(true);
    expect(f.rewardTicks).toBe(1000);
    expect(f.riskTicks).toBe(500);
  });

  it("sizes a short from a fixed amount", () => {
    expect(riskQty(10_000, 50, "amount", 100, 104)).toBe(12.5);
    const f = plannerFigures("short", 100, 92, 104, { sizing: { account: 10_000, risk: 50, mode: "amount" }, tick: 0.5 });
    expect(f.riskMoney).toBe(50);
    expect(f.rewardMoney).toBe(100);
    expect(f.riskTicks).toBe(8);
  });

  it("keeps the manual qty when there is no sizing", () => {
    const f = plannerFigures("long", 100, 110, 95, { qty: 3, tick: 0.01 });
    expect(f).toMatchObject({ qty: 3, sized: false, riskMoney: 15, rewardMoney: 30 });
  });

  it("floors qty so the real risk never exceeds the budget", () => {
    const q = riskQty(1000, 1, "pct", 3, 0); // 10 / 3
    expect(q).toBe(3.3333);
    expect(q * 3).toBeLessThanOrEqual(10);
    expect(riskQty(1000, 1, "pct", 3, 0, 0)).toBe(3);
  });

  it("returns zero qty for a stop on the entry or a zero budget", () => {
    expect(riskQty(10_000, 1, "pct", 100, 100)).toBe(0);
    expect(riskQty(0, 1, "pct", 100, 95)).toBe(0);
    expect(riskAmount(10_000, 2, "pct")).toBe(200);
    expect(riskAmount(10_000, 75, "amount")).toBe(75);
  });

  it("counts ticks and rejects an unusable tick", () => {
    expect(ticksBetween(100, 95, 0.25)).toBe(20);
    expect(ticksBetween(0.3, 0.1, 0.1)).toBe(2); // float noise rounds away
    expect(ticksBetween(100, 95, 0)).toBeNull();
  });
});

describe("handle dragging", () => {
  const rect: Drawing = { id: "r", type: "rect", points: [{ time: 1, price: 10 }, { time: 5, price: 20 }] };

  it("moves a plain point", () => {
    expect(dragHandle(rect, 1, { time: 7, price: 30 }).points).toEqual([{ time: 1, price: 10 }, { time: 7, price: 30 }]);
  });

  it("moves the derived corners of a box", () => {
    expect(dragHandle(rect, 2, { time: 0, price: 25 }).points).toEqual([{ time: 0, price: 10 }, { time: 5, price: 25 }]);
    expect(dragHandle(rect, 3, { time: 6, price: 5 }).points).toEqual([{ time: 1, price: 5 }, { time: 6, price: 20 }]);
  });

  it("moves only the price of a position's target and stop, and its end time", () => {
    const pos: Drawing = { id: "p", type: "long", points: [{ time: 1, price: 100 }, { time: 9, price: 110 }, { time: 9, price: 95 }] };
    expect(dragHandle(pos, 1, { time: 3, price: 120 }).points[1]).toEqual({ time: 9, price: 120 });
    expect(dragHandle(pos, 2, { time: 3, price: 90 }).points[2]).toEqual({ time: 9, price: 90 });
    const wider = dragHandle(pos, 3, { time: 15, price: 1 }).points;
    expect([wider[1].time, wider[2].time, wider[0]]).toEqual([15, 15, { time: 1, price: 100 }]);
    expect(pos.points[1].price).toBe(110); // the original is untouched
  });
});

describe("stored drawings", () => {
  it("migrates the v1 shapes to points", () => {
    expect(normalizeDrawing({ id: "a", type: "trend", a: { time: 1, price: 2 }, b: { time: 3, price: 4 }, color: "#22c55e" })).toEqual({
      id: "a",
      type: "trend",
      points: [{ time: 1, price: 2 }, { time: 3, price: 4 }],
      color: "#22c55e",
    });
    expect(normalizeDrawing({ id: "h", type: "hline", price: 50 })?.points).toEqual([{ time: 0, price: 50 }]);
    expect(normalizeDrawing({ id: "c", type: "channel", a: { time: 1, price: 10 }, b: { time: 2, price: 12 }, offset: 5 })?.points[2]).toEqual({ time: 1, price: 15 });
    expect(normalizeDrawing({ id: "t", type: "text", a: { time: 1, price: 2 }, text: "hi" })).toMatchObject({ points: [{ time: 1, price: 2 }], text: "hi" });
  });

  it("validates styles and rejects broken entries", () => {
    const d = normalizeDrawing({ id: "x", type: "rect", points: [{ time: 1, price: 1 }], width: 99, fill: 3, dash: "wavy", color: "red", locked: true });
    expect(d).toEqual({ id: "x", type: "rect", points: [{ time: 1, price: 1 }], width: 8, fill: 1, locked: true });
    expect(normalizeDrawing({ id: "x", type: "nope", points: [] })).toBeNull();
    expect(normalizeDrawing({ id: "x", type: "trend", points: [{ time: "1", price: 1 }] })).toBeNull();
  });

  it("parses the per-symbol map and counts what it drops", () => {
    const { map, dropped } = normalizeMap({ BTCUSDT: [{ id: "a", type: "hline", price: 1 }, { bad: true }], ETHUSDT: [], XRPUSDT: "x" });
    expect(Object.keys(map)).toEqual(["BTCUSDT"]);
    expect(dropped).toBe(2);
    expect(normalizeMap(null)).toEqual({ map: {}, dropped: 0 });
  });
});
