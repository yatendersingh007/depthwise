import { describe, expect, it } from "vitest";
import { INDICATORS, checkNumberParam, indicatorDef, indicatorTitle, type NumberParam } from "./indicatorCatalog";
import {
  DEFAULT_INDICATORS,
  MAX_STORED_INDICATORS,
  cloneInstances,
  createInstance,
  duplicateInstance,
  instanceLabels,
  migrateIndicators,
  moveInstance,
  removeInstance,
  resolvePanes,
  restoreInstance,
  restoreEditSession,
  movePane,
  paneGroups,
  sanitizeInstances,
  updateInstance,
  withOutputStyle,
  type IndicatorInstance,
} from "./indicatorModel";
import { indicatorPlots, instanceOutputs, lineOptions, withOpacity } from "./plots";
import type { Candle } from "./types";

/** Deterministic pseudo-random walk. */
function walk(count: number): Candle[] {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let price = 100;
  return Array.from({ length: count }, (_, i) => {
    const open = price;
    price = Math.max(1, price + (rand() - 0.5) * 4);
    const high = Math.max(open, price) + rand();
    const low = Math.min(open, price) - rand();
    return { time: 1_700_000_000 + i * 3600, open, high, low, close: price, volume: 100 + rand() * 900 };
  });
}

describe("indicator catalog", () => {
  it("has 40+ unique indicators that all compute on real-looking data", () => {
    expect(INDICATORS.length).toBeGreaterThanOrEqual(40);
    expect(new Set(INDICATORS.map((d) => d.type)).size).toBe(INDICATORS.length);
    const candles = walk(400);
    for (const def of INDICATORS) {
      const inst = createInstance(def.type, def.type === "avwap" ? { anchor: candles[100].time } : {});
      const plots = indicatorPlots(candles, [inst]);
      if (def.custom) expect(plots).toEqual([]);
      else expect(plots.length, def.type).toBeGreaterThan(0);
      for (const p of plots) {
        expect(p.values.length, p.id).toBe(candles.length);
        expect(p.values.some((v) => v != null && Number.isFinite(v)), p.id).toBe(true);
      }
    }
  });

  it("titles list numeric params and non-default choices", () => {
    const bb = indicatorDef("bb")!;
    expect(indicatorTitle(bb, { period: 20, mult: 2, source: "close" })).toBe("BB 20 2");
    expect(indicatorTitle(bb, { period: 20, mult: 2.5, source: "hl2" })).toBe("BB 20 2.5 HL/2");
    expect(indicatorTitle(indicatorDef("pivots")!, { kind: "camarilla", period: "auto" })).toBe("Pivots Camarilla");
  });
});

describe("indicator instances", () => {
  it("migrates version-1 settings, keeping parameters of enabled slots", () => {
    const list = migrateIndicators({
      sma: { enabled: true, period: 30 },
      ema: { enabled: false, period: 50 },
      bb: { enabled: true, period: 21, mult: 2.5 },
      macd: { enabled: true, fast: 8, slow: 21, signal: 5 },
      vwap: { enabled: false },
    });
    expect(list.map((i) => [i.type, i.params])).toEqual([
      ["sma", { period: 30, source: "close" }],
      ["bb", { period: 21, mult: 2.5, source: "close" }],
      ["macd", { fast: 8, slow: 21, signal: 5, source: "close" }],
    ]);
  });

  it("uses defaults when nothing was saved", () => {
    expect(migrateIndicators(undefined).map((i) => i.type)).toEqual(DEFAULT_INDICATORS.map((i) => i.type));
  });

  it("sanitizes stored instances", () => {
    const list = sanitizeInstances([
      { id: "a", type: "rsi", params: { period: 9999, source: "nope" }, color: "javascript:alert(1)", lineWidth: 9, visible: true },
      { id: "a", type: "ema", params: { period: "12" }, color: "#ff0000", lineWidth: 3, visible: false, pane: "with:zzz" },
      { id: "b", type: "unknown" },
      "junk",
    ]);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ id: "a", params: { period: 500, source: "close" }, color: indicatorDef("rsi")!.color, lineWidth: 2 });
    expect(list[1].id).not.toBe("a");
    expect(list[1]).toMatchObject({ params: { period: 12, source: "close" }, color: "#ff0000", lineWidth: 3, visible: false, pane: undefined });
    // No 30 cap: 40 stored instances all survive; only a far-off safety ceiling applies.
    expect(sanitizeInstances(new Array(40).fill({ type: "sma" }))).toHaveLength(40);
    expect(sanitizeInstances(new Array(MAX_STORED_INDICATORS + 5).fill({ type: "sma" }))).toHaveLength(MAX_STORED_INDICATORS);
  });

  it("keeps valid per-output styles and drops bad ones", () => {
    const [inst] = sanitizeInstances([
      {
        type: "macd",
        outputs: {
          macd: { color: "#ff0000", opacity: 0.5, lineStyle: "dashed", plot: "step", visible: false },
          signal: { color: "url(evil)", opacity: 7, plot: "area" },
          "bad key!": { visible: false },
          hist: "nope",
        },
      },
    ]);
    expect(inst.outputs).toEqual({ macd: { color: "#ff0000", opacity: 0.5, lineStyle: "dashed", plot: "step", visible: false }, signal: { opacity: 1 } });
  });

  it("gives a second instance of the same type a different color and a distinct label", () => {
    const a = createInstance("ema");
    const b = createInstance("ema", {}, [a]);
    const c = createInstance("ema", {}, [a, b]);
    expect(a.color).toBe(indicatorDef("ema")!.color);
    expect(new Set([a.color, b.color, c.color]).size).toBe(3);
    const labels = instanceLabels([a, b, c, createInstance("ema", { period: 20 })]);
    expect([...labels.values()]).toEqual(["EMA 50", "EMA 50 #2", "EMA 50 #3", "EMA 20"]);
  });

  it("duplicates identically, moves in layer order and restores a snapshot", () => {
    const sma = createInstance("sma");
    const rsi: IndicatorInstance = { ...createInstance("rsi"), outputs: { rsi: { color: "#00ff00" } } };
    const dup = duplicateInstance([sma, rsi], rsi.id);
    expect(dup).toHaveLength(3);
    expect(dup[2]).toMatchObject({ type: "rsi", params: rsi.params, color: rsi.color, outputs: { rsi: { color: "#00ff00" } } });
    expect(dup[2].id).not.toBe(rsi.id);
    expect(dup[2].outputs).not.toBe(rsi.outputs);
    expect(moveInstance([sma, rsi], sma.id, 1).map((i) => i.id)).toEqual([rsi.id, sma.id]);
    expect(moveInstance([sma, rsi], sma.id, -1).map((i) => i.id)).toEqual([sma.id, rsi.id]);
    const edited = updateInstance([sma, rsi], rsi.id, { color: "#123456", params: { period: 3, source: "close" } });
    expect(restoreInstance(edited, rsi)).toEqual([sma, rsi]);
  });

  it("cancelling a settings session also undoes a pane reorder made from it", () => {
    const sma = createInstance("sma");
    const rsi = createInstance("rsi");
    const macd = createInstance("macd");
    const before = [sma, rsi, macd];
    const rsiGroup = paneGroups(before).find((g) => g.ids.includes(rsi.id))!.group;
    const moved = updateInstance(movePane(before, rsiGroup, 1), rsi.id, { color: "#123456" });
    expect(moved.map((i) => i.id)).toEqual([sma.id, macd.id, rsi.id]);
    expect(restoreEditSession(moved, before, rsi)).toEqual(before);
    // Removed meanwhile stays removed; added meanwhile is kept.
    const extra = createInstance("ema");
    expect(restoreEditSession([...moved.filter((i) => i.id !== sma.id), extra], before, rsi).map((i) => i.id)).toEqual([rsi.id, macd.id, extra.id]);
  });

  it("merges output style patches and drops empty entries", () => {
    const inst = createInstance("macd");
    const a = withOutputStyle(inst, "signal", { color: "#ff0000" });
    expect(a).toEqual({ signal: { color: "#ff0000" } });
    expect(withOutputStyle({ ...inst, outputs: a }, "signal", { color: undefined })).toBeUndefined();
  });

  it("checks typed numbers with an inline message instead of clamping", () => {
    const period = indicatorDef("rsi")!.params[0] as NumberParam;
    expect(checkNumberParam(period, "0")).toEqual({ ok: false, message: "Length must be from 2 to 500." });
    expect(checkNumberParam(period, "14.5")).toMatchObject({ ok: false });
    expect(checkNumberParam(period, "")).toMatchObject({ ok: false });
    expect(checkNumberParam(period, "21")).toEqual({ ok: true, value: 21 });
  });

  it("resolves panes: overlays on price, oscillators alone, links share", () => {
    const sma = createInstance("sma");
    const rsi = createInstance("rsi");
    const mfi: IndicatorInstance = { ...createInstance("mfi"), pane: `with:${rsi.id}` };
    const smaOwn: IndicatorInstance = { ...createInstance("sma"), pane: "own" };
    const macdMain: IndicatorInstance = { ...createInstance("macd"), pane: "main" };
    const hidden: IndicatorInstance = { ...createInstance("atr"), visible: false };
    const linkToHidden: IndicatorInstance = { ...createInstance("cci"), pane: `with:${hidden.id}` };
    const panes = resolvePanes([mfi, sma, rsi, smaOwn, macdMain, hidden, linkToHidden, createInstance("vp")]);
    expect([...panes.keys()]).toEqual([mfi.id, sma.id, rsi.id, smaOwn.id, macdMain.id, linkToHidden.id]);
    expect(panes.get(sma.id)).toBe("main");
    expect(panes.get(mfi.id)).toBe(rsi.id);
    expect(panes.get(smaOwn.id)).toBe(smaOwn.id);
    // An oscillator moved to the price pane draws there (on its own hidden axis, see plots).
    expect(panes.get(macdMain.id)).toBe("main");
    expect(panes.get(linkToHidden.id)).toBe(linkToHidden.id);
  });

  it("draws non-price indicators on the price pane on their own scale, never the price axis", () => {
    const candles = walk(200);
    const obv: IndicatorInstance = { ...createInstance("obv"), pane: "main" };
    const macd: IndicatorInstance = { ...createInstance("macd"), pane: "main" };
    const sma = createInstance("sma");
    const plots = indicatorPlots(candles, [obv, macd, sma]);
    for (const p of plots.filter((p) => p.id.startsWith(obv.id) || p.id.startsWith(macd.id))) {
      expect(p.pane).toBe("main");
      expect(p.priceScaleId, p.id).toMatch(/^ix-/);
      // Histograms on the price pane cannot take a separate scale in the chart, so they draw as lines there.
      expect(p.type).toBe("line");
      expect(lineOptions(p).priceScaleId).toBe(p.priceScaleId);
    }
    const smaPlot = plots.find((p) => p.id.startsWith(sma.id))!;
    expect(smaPlot.priceScaleId).toBeUndefined();
    expect(lineOptions(smaPlot)).not.toHaveProperty("priceScaleId");
    // In its own pane, OBV keeps the pane's scale.
    expect(indicatorPlots(candles, [createInstance("obv")])[0].priceScaleId).toBeUndefined();
  });

  it("applies per-output color, opacity, line style, plot type and visibility", () => {
    const candles = walk(200);
    const keys = instanceOutputs(createInstance("macd")).map((o) => o.key);
    expect(keys.length).toBeGreaterThanOrEqual(3);
    const [first, second, third] = keys;
    const macd: IndicatorInstance = {
      ...createInstance("macd"),
      outputs: { [first]: { color: "#ff0000", opacity: 0.5, plot: "step", lineStyle: "dotted" }, [second]: { visible: false }, [third]: { plot: "dots" } },
    };
    const plots = indicatorPlots(candles, [macd]);
    expect(plots.map((p) => p.id.split(".")[1])).toEqual(keys.filter((k) => k !== second));
    const a = plots.find((p) => p.id.endsWith(`.${first}`))!;
    expect(a).toMatchObject({ color: "rgba(255,0,0,0.5)", step: true, lineStyle: "dotted", type: "line" });
    expect(plots.find((p) => p.id.endsWith(`.${third}`))).toMatchObject({ type: "line", dots: true });
    expect(withOpacity("#3b9eff", 0.25)).toBe("rgba(59,158,255,0.25)");
    expect(withOpacity("rgba(34,197,94,0.45)", 0.5)).toBe("rgba(34,197,94,0.225)");
    expect(withOpacity("#3b9eff", undefined)).toBe("#3b9eff");
  });

  it("clones with fresh ids and remapped pane links; removing unlinks", () => {
    const rsi = createInstance("rsi");
    const mfi: IndicatorInstance = { ...createInstance("mfi"), pane: `with:${rsi.id}` };
    const [rsi2, mfi2] = cloneInstances([rsi, mfi]);
    expect(rsi2.id).not.toBe(rsi.id);
    expect(mfi2.pane).toBe(`with:${rsi2.id}`);
    expect(removeInstance([rsi, mfi], rsi.id)).toEqual([{ ...mfi, pane: undefined }]);
  });
});
