import { describe, expect, it } from "vitest";
import { acceptsInput, indicatorDef, paramSummary } from "./indicatorCatalog";
import {
  cloneInstances,
  createInstance,
  defaultsOf,
  dropTarget,
  duplicateInstance,
  instanceLabels,
  inputOptions,
  intervalForSeconds,
  moveInstanceTo,
  movePane,
  onTimeframe,
  paneGroups,
  placePane,
  presetOf,
  removeInstance,
  resolvePanes,
  sanitizeDefaults,
  sanitizeDisplay,
  sanitizeInstance,
  sanitizeInstances,
  sanitizeTimeframes,
  setInput,
  shownOnTimeframe,
  timeframePreset,
  type IndicatorInstance,
} from "./indicatorModel";
import { computeInstance, computeWithInput, indicatorPlots, instanceOutputs, seriesCandles } from "./plots";
import { flatSeries } from "./testing/candles";

const inst = (id: string, type: string, extra: Partial<IndicatorInstance> = {}): IndicatorInstance => ({ ...createInstance(type), id, ...extra });

/** A gently rising, wobbling close series (hourly bars). */
const candles = flatSeries(Array.from({ length: 160 }, (_, i) => 100 + i * 0.3 + Math.sin(i / 3) * 4));

describe("display options (indicators-22)", () => {
  it("keeps only real switches and a valid precision", () => {
    expect(sanitizeDisplay({ axisLabel: false, legendValues: false, legendInputs: false, precision: 3 })).toEqual({
      axisLabel: false,
      legendValues: false,
      legendInputs: false,
      precision: 3,
    });
    expect(sanitizeDisplay({ axisLabel: true, precision: 99 })).toBeUndefined();
    expect(sanitizeDisplay({ precision: 1.5 })).toBeUndefined();
    expect(sanitizeDisplay([])).toBeUndefined();
  });

  it("hides the axis tag and applies the precision on every drawn output", () => {
    const rsi = inst("r", "rsi", { display: { axisLabel: false, precision: 4 } });
    const plots = indicatorPlots(candles, [rsi]);
    expect(plots.length).toBeGreaterThan(0);
    expect(plots.every((p) => p.lastValueVisible === false && p.precision === 4)).toBe(true);
    const plain = indicatorPlots(candles, [inst("r", "rsi")]);
    expect(plain[0].lastValueVisible).toBe(true);
  });

  it("drops the parameters from the label when legend inputs are off", () => {
    const labels = instanceLabels([inst("a", "rsi"), inst("b", "rsi", { display: { legendInputs: false } })]);
    expect(labels.get("a")).toBe("RSI 14");
    expect(labels.get("b")).toBe("RSI");
  });

  it("survives storage", () => {
    const back = sanitizeInstance(JSON.parse(JSON.stringify(inst("a", "ema", { display: { legendValues: false } }))));
    expect(back?.display).toEqual({ legendValues: false });
  });
});

describe("timeframe visibility (indicators-23)", () => {
  it("normalizes ranges: open ends dropped, swapped ends fixed, junk ignored", () => {
    expect(sanitizeTimeframes({ min: "1m", max: "1M" })).toBeUndefined();
    expect(sanitizeTimeframes({ min: "4h", max: "15m" })).toEqual({ min: "15m", max: "4h" });
    expect(sanitizeTimeframes({ min: "7h" })).toBeUndefined();
    expect(sanitizeTimeframes({ max: "1d" })).toEqual({ max: "1d" });
  });

  it("presets mean this one / this and longer / this and shorter", () => {
    expect(timeframePreset("all", "1h")).toBeUndefined();
    expect(timeframePreset("only", "1h")).toEqual({ min: "1h", max: "1h" });
    expect(timeframePreset("up", "1h")).toEqual({ min: "1h" });
    expect(timeframePreset("down", "1h")).toEqual({ max: "1h" });
    expect(presetOf({ min: "1h" }, "1h")).toBe("up");
    expect(presetOf({ min: "1h" }, "4h")).toBe("custom");
    expect(presetOf(undefined, "4h")).toBe("all");
  });

  it('"this one only" hides the indicator after a timeframe switch', () => {
    const ema = inst("e", "ema", { timeframes: timeframePreset("only", "1h") });
    expect(shownOnTimeframe(ema, "1h")).toBe(true);
    expect(shownOnTimeframe(ema, "4h")).toBe(false);
    expect(onTimeframe([ema], "4h")[0].visible).toBe(false);
    // The chart reads the timeframe from the candle spacing (hourly fixtures) or takes it explicitly.
    expect(indicatorPlots(candles, [ema]).length).toBe(1);
    expect(indicatorPlots(candles, [ema], "4h")).toEqual([]);
  });

  it("frees the pane of an oscillator hidden on this timeframe", () => {
    const list = [inst("r", "rsi", { timeframes: { max: "15m" } }), inst("m", "macd")];
    expect(paneGroups(onTimeframe(list, "1h")).map((g) => g.group)).toEqual(["m"]);
  });

  it("maps a bar length to the nearest timeframe", () => {
    expect(intervalForSeconds(3600)).toBe("1h");
    expect(intervalForSeconds(86_400 * 31)).toBe("1M");
    expect(intervalForSeconds(14_400)).toBe("4h");
  });
});

describe("apply to output of (indicators-16)", () => {
  it("only single-source indicators accept an input", () => {
    expect(acceptsInput(indicatorDef("sma")!)).toBe(true);
    expect(acceptsInput(indicatorDef("rsi")!)).toBe(true);
    expect(acceptsInput(indicatorDef("atr")!)).toBe(false);
    expect(acceptsInput(indicatorDef("keltner")!)).toBe(false);
    expect(acceptsInput(indicatorDef("vp")!)).toBe(false);
  });

  it("computes an SMA of RSI on the RSI values and pads it back to the candle count", () => {
    const rsi = inst("rsi", "rsi");
    const sma = inst("sma", "sma", { params: { period: 5, source: "close" } });
    const list = setInput([rsi, sma], "sma", { from: "rsi", output: "rsi" });
    const linked = list.find((i) => i.id === "sma")!;
    const rsiValues = computeInstance(candles, rsi).outputs[0].values;
    const out = computeWithInput(candles, linked, list).outputs[0].values;
    expect(out).toHaveLength(candles.length);
    const last = candles.length - 1;
    const expected = rsiValues.slice(last - 4).reduce((s, v) => s! + v!, 0)! / 5;
    expect(out[last]).toBeCloseTo(expected, 8);
    // Nothing before the RSI warm-up plus the SMA length.
    const first = rsiValues.findIndex((v) => v != null);
    expect(out.slice(0, first + 4).every((v) => v == null)).toBe(true);
  });

  it("draws the linked instance in its source's pane and labels it", () => {
    const list = setInput([inst("rsi", "rsi"), inst("ema", "ema")], "ema", { from: "rsi", output: "rsi" });
    expect(list[1].pane).toBe("with:rsi");
    expect(resolvePanes(list).get("ema")).toBe("rsi");
    expect(instanceLabels(list).get("ema")).toBe("EMA 50 of RSI");
    const plots = indicatorPlots(candles, list);
    expect(plots.find((p) => p.id.startsWith("ema"))?.pane).toBe("rsi");
    // Clearing the input puts it back on price, in its default pane.
    const cleared = setInput(list, "ema", null);
    expect(cleared[1].input).toBeUndefined();
    expect(resolvePanes(cleared).get("ema")).toBe("main");
  });

  it("an input from a price-pane overlay stays on the price pane", () => {
    const list = setInput([inst("s", "sma"), inst("e", "ema")], "e", { from: "s", output: "ma" });
    expect(list[1].pane).toBe("main");
  });

  it("offers no output that would make a loop", () => {
    const a = inst("a", "sma");
    const b = inst("b", "ema", { input: { from: "a", output: "x" } });
    const c = inst("c", "rsi");
    const opts = inputOptions([a, b, c], "a", instanceOutputs).map((o) => o.from);
    expect(opts).toContain("c");
    expect(opts).not.toContain("b");
    expect(opts).not.toContain("a");
  });

  it("removing the source unlinks its dependents; broken and looping links are dropped from storage", () => {
    const list = setInput([inst("rsi", "rsi"), inst("ema", "ema")], "ema", { from: "rsi", output: "rsi" });
    const after = removeInstance(list, "rsi");
    expect(after[0].input).toBeUndefined();
    expect(after[0].pane).toBeUndefined();
    const stored = sanitizeInstances([
      inst("a", "sma", { input: { from: "b", output: "x" } }),
      inst("b", "ema", { input: { from: "a", output: "x" } }),
      inst("c", "ema", { input: { from: "gone", output: "x" } }),
      inst("d", "atr", { input: { from: "a", output: "x" } }),
    ]);
    expect(stored.filter((i) => i.input).length).toBe(1);
    expect(stored.find((i) => i.id === "c")?.input).toBeUndefined();
    expect(stored.find((i) => i.id === "d")?.input).toBeUndefined();
  });

  it("copies keep their links inside the copied set", () => {
    const list = setInput([inst("rsi", "rsi"), inst("ema", "ema")], "ema", { from: "rsi", output: "rsi" });
    const copy = cloneInstances(list);
    expect(copy[1].input?.from).toBe(copy[0].id);
    expect(cloneInstances([list[1]])[0].input).toBeUndefined();
    expect(duplicateInstance(list, "ema")[2].input).toEqual({ from: "rsi", output: "rsi" });
  });

  it("an error in the source is reported, not thrown", () => {
    const orphan = inst("x", "sma", { input: { from: "missing", output: "rsi" } });
    expect(computeWithInput(candles, orphan, [orphan]).error).toMatch(/no longer/);
  });

  it("builds flat candles from a series, filling gaps", () => {
    const { candles: out, offset } = seriesCandles(candles.slice(0, 5), [null, 2, null, 4, 5]);
    expect(offset).toBe(1);
    expect(out.map((c) => c.close)).toEqual([2, 2, 4, 5]);
    expect(out[0].high).toBe(2);
  });
});

describe("layer order and pane drag (indicators-16, g5)", () => {
  const list = () => [inst("a", "sma"), inst("b", "ema"), inst("c", "bb")];

  it("brings to front and sends to back", () => {
    expect(moveInstanceTo(list(), "a", "front").map((i) => i.id)).toEqual(["b", "c", "a"]);
    expect(moveInstanceTo(list(), "c", "back").map((i) => i.id)).toEqual(["c", "a", "b"]);
  });

  const panes = () => [inst("sma", "sma"), inst("rsi", "rsi"), inst("macd", "macd"), inst("stoch", "stochRsi")];
  const order = (l: IndicatorInstance[]) => paneGroups(l).map((g) => g.group);

  it("drops a dragged pane before or after another one", () => {
    expect(order(placePane(panes(), "stoch", "rsi", "before"))).toEqual(["stoch", "rsi", "macd"]);
    expect(order(placePane(panes(), "rsi", "stoch", "after"))).toEqual(["macd", "stoch", "rsi"]);
    expect(placePane(panes(), "rsi", "rsi", "after").map((i) => i.id)).toEqual(panes().map((i) => i.id));
    const shown = ["rsi", "macd", "stoch"];
    expect(dropTarget(shown, "rsi", 2)).toEqual({ target: "stoch", where: "after" });
    expect(dropTarget(shown, "stoch", 0)).toEqual({ target: "rsi", where: "before" });
    expect(dropTarget(shown, "macd", 1)).toBeNull();
    expect(dropTarget(shown, "macd", 9)).toEqual({ target: "stoch", where: "after" });
  });

  it("moves among the panes shown, stepping over one hidden on this timeframe", () => {
    const list = panes();
    expect(order(movePane(list, "stoch", -1, ["rsi", "stoch"]))).toEqual(["stoch", "rsi", "macd"]);
  });
});

describe("my default per type (indicators-21)", () => {
  it("new instances start from the saved default; a sibling's color is never reused", () => {
    const tuned = { ...createInstance("rsi"), params: { period: 21, source: "hl2" }, color: "#123456", lineWidth: 3 as const, display: { precision: 1 } };
    const mine = defaultsOf(tuned);
    const first = createInstance("rsi", {}, [], mine);
    expect(first.params).toEqual({ period: 21, source: "hl2" });
    expect(first.color).toBe("#123456");
    expect(first.lineWidth).toBe(3);
    expect(first.display).toEqual({ precision: 1 });
    const second = createInstance("rsi", {}, [first], mine);
    expect(second.color).not.toBe("#123456");
    expect(second.params.period).toBe(21);
  });

  it("validates stored defaults", () => {
    expect(sanitizeDefaults("rsi", { params: { period: 9999 }, color: "red;", lineWidth: 9 })).toEqual({ params: { period: 500, source: "close" }, lineWidth: 2 });
    expect(sanitizeDefaults("nope", { params: {} })).toBeUndefined();
    expect(sanitizeDefaults("rsi", "x")).toBeUndefined();
  });
});

describe("picker row text (indicators-7)", () => {
  it("summarizes default parameters in words", () => {
    expect(paramSummary(indicatorDef("rsi")!)).toBe("Length 14 · Close");
    expect(paramSummary(indicatorDef("vwap")!)).not.toMatch(/undefined/);
  });
});
