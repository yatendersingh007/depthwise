import { describe, expect, it } from "vitest";
import { createInstance, removePane } from "@/lib/indicatorModel";
import { INDICATOR_UNDO_LIMIT, emptyHistory, record, redoStep, undoStep } from "./history";
import { paneHeadTop, paneTitle } from "./PaneHeaders";

describe("indicator undo/redo (indicators-14)", () => {
  it("undoes a removed pane and redoes it", () => {
    const before = [createInstance("sma"), { ...createInstance("rsi"), id: "rsi" }];
    const after = removePane(before, "rsi");
    let h = record(emptyHistory(), before);

    const back = undoStep(h, after)!;
    expect(back.list).toBe(before);
    h = back.history;
    expect(undoStep(h, before)).toBeNull();

    const again = redoStep(h, before)!;
    expect(again.list).toBe(after);
    expect(redoStep(again.history, after)).toBeNull();
  });

  it("a new change clears redo and the stack is capped", () => {
    const a = [createInstance("sma")];
    let h = record(emptyHistory(), a);
    h = undoStep(h, [])!.history;
    expect(h.future).toHaveLength(1);
    h = record(h, a);
    expect(h.future).toHaveLength(0);
    for (let i = 0; i < INDICATOR_UNDO_LIMIT + 10; i++) h = record(h, a);
    expect(h.past).toHaveLength(INDICATOR_UNDO_LIMIT);
  });

  it("names a pane after the legend labels of its indicators", () => {
    const list = [{ ...createInstance("macd"), id: "m" }, { ...createInstance("atr"), id: "a", pane: "with:m" as const }];
    expect(paneTitle(list, ["m", "a"])).toMatch(/^MACD .* · ATR \d+$/);
  });
});

describe("pane header placement", () => {
  it("sits just inside its pane, but never over the OHLC legend (a maximized pane starts at the top)", () => {
    expect(paneHeadTop(300, 54)).toBe(302);
    expect(paneHeadTop(0, 54)).toBe(54);
    expect(paneHeadTop(0, 0)).toBe(2);
  });
});
