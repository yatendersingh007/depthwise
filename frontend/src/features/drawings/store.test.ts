import { beforeEach, describe, expect, it } from "vitest";
import type { Drawing } from "./model";
import {
  clearCounts,
  clearDrawings,
  commitDrawings,
  drawingsFor,
  getDrawingsState,
  nextSnap,
  normalizePrefs,
  previewDrawing,
  rebaseHistory,
  redo,
  settlePreview,
  undo,
} from "./store";

const d = (id: string, locked = false): Drawing => ({ id, type: "rect", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], ...(locked ? { locked: true } : {}) });

let n = 0;
/** A fresh symbol per test: the store is module-wide. */
const sym = () => `TEST${++n}USDT`;

describe("Clear drawings", () => {
  let symbol = "";
  beforeEach(() => {
    symbol = sym();
    commitDrawings(symbol, [d("l1", true), d("l2", true), d("u1"), d("u2"), d("u3")]);
  });

  it("keeps locked drawings and brings all five back with one undo", () => {
    expect(clearCounts(drawingsFor(symbol), false)).toEqual({ remove: 3, keep: 2 });
    expect(clearDrawings(symbol, false)).toBe(3);
    expect(drawingsFor(symbol).map((x) => x.id)).toEqual(["l1", "l2"]);
    undo();
    expect(drawingsFor(symbol)).toHaveLength(5);
  });

  it("removes locked ones too when asked", () => {
    expect(clearCounts(drawingsFor(symbol), true)).toEqual({ remove: 5, keep: 0 });
    expect(clearDrawings(symbol, true)).toBe(5);
    expect(drawingsFor(symbol)).toHaveLength(0);
  });

  it("treats every drawing as locked while the canvas lock is on", () => {
    expect(clearCounts(drawingsFor(symbol), false, true)).toEqual({ remove: 0, keep: 5 });
    const past = getDrawingsState().past.length;
    expect(clearDrawings(symbol, false, true)).toBe(0);
    expect(getDrawingsState().past.length).toBe(past); // no empty undo step
  });
});

describe("fill slider", () => {
  it("adds one undo step for a whole drag", () => {
    const symbol = sym();
    commitDrawings(symbol, [d("r")]);
    const before = getDrawingsState().past.length;
    for (let i = 1; i <= 20; i++) previewDrawing(symbol, "r", { fill: i / 20 });
    expect(drawingsFor(symbol)[0].fill).toBe(1);
    expect(getDrawingsState().past.length).toBe(before);
    settlePreview();
    expect(getDrawingsState().past.length).toBe(before + 1);
    settlePreview(); // a second release adds nothing
    expect(getDrawingsState().past.length).toBe(before + 1);
    undo();
    expect(drawingsFor(symbol)[0].fill).toBeUndefined();
    redo();
    expect(drawingsFor(symbol)[0].fill).toBe(1);
  });
});

describe("remote sync", () => {
  it("re-bases undo history instead of dropping it", () => {
    const a = [d("a")];
    const b = [d("b")];
    const prev = { AAA: a, BBB: b };
    const next = { AAA: a, BBB: [d("b2")] };
    const past = [{ AAA: [], BBB: b }];
    const out = rebaseHistory(prev, next, past, []);
    // AAA's local history survives; BBB takes the remote value in every step.
    expect(out.past).toEqual([{ AAA: [], BBB: [d("b2")] }]);
    expect(rebaseHistory(prev, prev, past, []).past).toBe(past);
  });
});

describe("prefs", () => {
  it("maps the old magnet flag to hard snap and validates the rest", () => {
    expect(normalizePrefs({ magnet: true }).snap).toBe("hard");
    expect(normalizePrefs({}).snap).toBe("off");
    expect(normalizePrefs({}).snapIndicators).toBe(false);
    expect(normalizePrefs({ snapIndicators: true }).snapIndicators).toBe(true);
    expect(normalizePrefs({ snap: "soft", sticky: true, plannerSide: "short" })).toMatchObject({ snap: "soft", sticky: true, plannerSide: "short" });
    expect(normalizePrefs({ groupTool: { planner: "short" } as never }).groupTool.planner).toBe("long");
  });

  it("cycles snap Off, Soft, Hard", () => {
    expect(nextSnap("off")).toBe("soft");
    expect(nextSnap("soft")).toBe("hard");
    expect(nextSnap("hard")).toBe("off");
  });
});
