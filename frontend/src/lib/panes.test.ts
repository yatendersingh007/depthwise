import { describe, expect, it } from "vitest";
import {
  COLLAPSED_PANE_PX,
  DEFAULT_TOP_MARGIN,
  MAX_TOP_MARGIN,
  PRICE_PANE_STRETCH,
  createInstance,
  legendTopMargin,
  movePane,
  paneGroups,
  paneLayout,
  removePane,
  resolvePanes,
  sanitizeInstance,
  sanitizeInstances,
  setPaneCollapsed,
  withPaneStretches,
  type IndicatorInstance,
} from "./indicatorModel";

const inst = (id: string, type: string, extra: Partial<IndicatorInstance> = {}): IndicatorInstance => ({ ...createInstance(type), id, ...extra });

/** SMA on the price pane, then RSI, MACD (with an ATR sharing its pane) and a Stoch RSI below. */
const sample = (): IndicatorInstance[] => [
  inst("sma", "sma"),
  inst("rsi", "rsi"),
  inst("macd", "macd"),
  inst("atr", "atr", { pane: "with:macd" }),
  inst("ema", "ema"),
  inst("stoch", "stochRsi"),
];

const order = (list: IndicatorInstance[]) => paneGroups(list).map((g) => g.group);

describe("indicator panes (indicators-12/14/15)", () => {
  it("lists lower panes top to bottom with the instances drawn in each", () => {
    expect(paneGroups(sample())).toEqual([
      { group: "rsi", ids: ["rsi"] },
      { group: "macd", ids: ["macd", "atr"] },
      { group: "stoch", ids: ["stoch"] },
    ]);
  });

  it("moves a pane up and down; price-pane overlays keep their list slots", () => {
    const list = sample();
    const down = movePane(list, "rsi", 1);
    expect(order(down)).toEqual(["macd", "rsi", "stoch"]);
    expect(down[0].id).toBe("sma");
    expect(down[4].id).toBe("ema");
    // The ATR still shares the MACD pane after the move.
    expect(resolvePanes(down).get("atr")).toBe("macd");
    const up = movePane(down, "stoch", -1);
    expect(order(up)).toEqual(["macd", "stoch", "rsi"]);
    // Impossible moves change nothing.
    expect(order(movePane(list, "rsi", -1))).toEqual(["rsi", "macd", "stoch"]);
    expect(order(movePane(list, "stoch", 1))).toEqual(["rsi", "macd", "stoch"]);
  });

  it("moves an oscillator onto the price pane and back (Price pane option for pane indicators)", () => {
    const list = sample().map((i) => (i.id === "rsi" ? { ...i, pane: "main" as const } : i));
    expect(resolvePanes(list).get("rsi")).toBe("main");
    expect(order(list)).toEqual(["macd", "stoch"]);
  });

  it("removes a whole pane, including indicators that share it", () => {
    const list = removePane(sample(), "macd");
    expect(list.map((i) => i.id)).toEqual(["sma", "rsi", "ema", "stoch"]);
  });

  it("keeps saved heights and the collapsed flag through storage", () => {
    const stored = JSON.parse(JSON.stringify(setPaneCollapsed([inst("rsi", "rsi", { paneStretch: 1.75 })], "rsi", true)));
    const [back] = sanitizeInstances(stored);
    expect(back.paneStretch).toBe(1.75);
    expect(back.paneCollapsed).toBe(true);
    expect(sanitizeInstance({ ...stored[0], paneStretch: -2, paneCollapsed: "yes" })).not.toHaveProperty("paneStretch");
    expect(sanitizeInstance({ ...stored[0], paneStretch: 1e9 })!.paneStretch).toBe(30);
    expect(setPaneCollapsed(stored, "rsi", false)[0].paneCollapsed).toBeUndefined();
  });

  it("lays panes out from saved weights, collapsed panes and a maximized pane", () => {
    const list = sample().map((i) => (i.id === "macd" ? { ...i, paneStretch: 2 } : i));
    const groups = order(list);
    expect(paneLayout(list, groups, null, 600)).toEqual({ main: PRICE_PANE_STRETCH, panes: [1, 2, 1] });

    // A collapsed pane gets about COLLAPSED_PANE_PX of the height.
    const collapsed = setPaneCollapsed(list, "rsi", true);
    const c = paneLayout(collapsed, groups, null, 600);
    const total = c.main + c.panes.reduce((a, b) => a + b, 0);
    expect((c.panes[0] / total) * 600).toBeCloseTo(COLLAPSED_PANE_PX, 0);
    expect(c.panes.slice(1)).toEqual([2, 1]);

    // Maximized: every other pane (the price pane too) is squeezed to its header.
    const m = paneLayout(list, groups, "macd", 600);
    const mt = m.main + m.panes.reduce((a, b) => a + b, 0);
    expect((m.panes[1] / mt) * 600).toBeGreaterThan(600 - 3 * COLLAPSED_PANE_PX - 1);
    expect((m.main / mt) * 600).toBeCloseTo(COLLAPSED_PANE_PX, 0);
    // A maximized pane that is gone is ignored.
    expect(paneLayout(list, groups, "gone", 600)).toEqual({ main: PRICE_PANE_STRETCH, panes: [1, 2, 1] });
  });

  it("reads dragged pane heights back as weights relative to the price pane", () => {
    const list = sample();
    const groups = order(list);
    // The library reports raw factors; the price pane at 6 means a pane at 4 now weighs 2.
    const next = withPaneStretches(list, groups, { main: 6, panes: [4, 2, 2] });
    expect(next.find((i) => i.id === "rsi")!.paneStretch).toBe(2);
    expect(next.find((i) => i.id === "macd")!.paneStretch).toBeUndefined();
    // Nothing moved: the very same list comes back (no save, no undo step).
    expect(withPaneStretches(list, groups, { main: 3, panes: [1, 1, 1] })).toBe(list);
    // A collapsed pane's squeezed weight is never saved as its height.
    const collapsed = setPaneCollapsed(list, "rsi", true);
    expect(withPaneStretches(collapsed, groups, { main: 3, panes: [0.1, 1, 1] })).toBe(collapsed);
  });
});

describe("legend room above the candles (runtime-ix-legend-overlap)", () => {
  it("reserves the legend stack's height at the top of the price pane, within bounds", () => {
    expect(legendTopMargin(20, 600)).toBe(DEFAULT_TOP_MARGIN);
    expect(legendTopMargin(114, 600)).toBe(0.2);
    expect(legendTopMargin(900, 600)).toBe(MAX_TOP_MARGIN);
    expect(legendTopMargin(100, 0)).toBe(DEFAULT_TOP_MARGIN);
  });
});
