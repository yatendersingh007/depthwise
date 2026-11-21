import { describe, expect, it } from "vitest";
import { createInstance, duplicateInstance } from "./indicatorModel";
import { indicatorPlots, priceLevelsAt, type Plot } from "./plots";

const plot = (over: Partial<Plot>): Plot => ({ id: "x", pane: "main", type: "line", title: "x", color: "#fff", values: [1, 2, 3], ...over });

describe("priceLevelsAt", () => {
  it("keeps only price-pane lines on the price scale with a value at the bar", () => {
    const plots = [
      plot({ id: "ma", values: [10, 11, 12] }),
      plot({ id: "gap", values: [null, null, null] }),
      plot({ id: "rsi", pane: "rsi-1", values: [50, 51, 52] }),
      plot({ id: "vol", type: "histogram", values: [5, 6, 7] }),
      plot({ id: "obv", priceScaleId: "obv", values: [100, 101, 102] }),
      plot({ id: "nan", values: [NaN, NaN, NaN] }),
      plot({ id: "band", values: [20, 21, 22] }),
    ];
    expect(priceLevelsAt(plots, 1)).toEqual([11, 21]);
    expect(priceLevelsAt(plots, 9)).toEqual([]);
  });
});

describe("indicatorPlots axis titles", () => {
  it("gives a duplicate the same '#2' name as the legend, so its price-axis tag is distinguishable", () => {
    const first = createInstance("sma", { length: 20 });
    const list = duplicateInstance([first], first.id);
    const candles = Array.from({ length: 40 }, (_, i) => ({ time: 1_700_000_000 + i * 60, open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1 }));
    const titles = indicatorPlots(candles, list).map((p) => p.title);
    expect(titles).toEqual(["SMA 20", "SMA 20 #2"]);
  });
});
