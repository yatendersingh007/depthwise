import { describe, expect, it } from "vitest";
import { INDICATORS, indicatorDef, indicatorTitle } from "./indicatorCatalog";
import {
  DEFAULT_INDICATORS,
  MAX_INDICATORS,
  cloneInstances,
  createInstance,
  migrateIndicators,
  removeInstance,
  resolvePanes,
  sanitizeInstances,
  type IndicatorInstance,
} from "./indicatorModel";
import { indicatorPlots } from "./plots";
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
    expect(sanitizeInstances(new Array(MAX_INDICATORS + 5).fill({ type: "sma" }))).toHaveLength(MAX_INDICATORS);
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
    expect(panes.get(macdMain.id)).toBe(macdMain.id);
    expect(panes.get(linkToHidden.id)).toBe(linkToHidden.id);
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
