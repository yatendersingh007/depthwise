import { describe, expect, it } from "vitest";
import { commitDrawings, drawingsFor } from "@/features/drawings/store";
import {
  DEFAULT_CANVAS_MODES,
  canvasModesSummary,
  drawingMovable,
  drawnIndicators,
  getCanvasModes,
  indicatorsEditable,
  normalizeCanvasModes,
  shownOrderLines,
  toggleAll,
  toggleHidden,
  toggleLocked,
  toggleScope,
  type CanvasModes,
} from "./canvasModes";

const modes = (patch: { hidden?: Partial<CanvasModes["hidden"]>; locked?: Partial<CanvasModes["locked"]> }): CanvasModes => ({
  hidden: { ...DEFAULT_CANVAS_MODES.hidden, ...patch.hidden },
  locked: { ...DEFAULT_CANVAS_MODES.locked, ...patch.locked },
});

describe("lock scopes", () => {
  it("locking drawings stops drawing drags but leaves indicators editable", () => {
    const m = modes({ locked: toggleScope(DEFAULT_CANVAS_MODES.locked, "drawings") });
    expect(drawingMovable({}, m)).toBe(false);
    expect(indicatorsEditable(m)).toBe(true);
  });

  it("locking indicators leaves drawings movable", () => {
    const m = modes({ locked: { indicators: true } });
    expect(drawingMovable({}, m)).toBe(true);
    expect(drawingMovable({ locked: true }, m)).toBe(false);
    expect(indicatorsEditable(m)).toBe(false);
  });

  it("All locks every scope, and a second press unlocks them", () => {
    const all = toggleAll({ drawings: true, indicators: false });
    expect(all).toEqual({ drawings: true, indicators: true });
    expect(toggleAll(all)).toEqual({ drawings: false, indicators: false });
  });
});

describe("hide scopes", () => {
  it("All hides drawings, indicators and positions & orders, then shows them again", () => {
    const hidden = toggleAll(DEFAULT_CANVAS_MODES.hidden);
    expect(hidden).toEqual({ drawings: true, indicators: true, positions: true });
    expect(toggleAll(hidden)).toEqual(DEFAULT_CANVAS_MODES.hidden);
  });

  it("hiding indicators turns every series off without touching the stored list", () => {
    const list = [
      { id: "a", visible: true },
      { id: "b", visible: false },
    ];
    expect(drawnIndicators(list, true).every((i) => !i.visible)).toBe(true);
    expect(list[0].visible).toBe(true);
    expect(drawnIndicators(list, false)).toBe(list);
  });

  it("hiding positions & orders removes the paper-trading lines", () => {
    const lines = [{ id: "pos" }];
    expect(shownOrderLines(lines, modes({ hidden: { positions: true } }))).toEqual([]);
    expect(shownOrderLines(lines, modes({ hidden: { drawings: true } }))).toBe(lines);
  });

  it("toggling hide twice leaves the drawings exactly as they were", () => {
    const list = [
      { id: "d1", type: "trend" as const, points: [{ time: 1, price: 2 }, { time: 3, price: 4 }], color: "#3b9eff" },
      { id: "d2", type: "hline" as const, points: [{ time: 0, price: 5 }], locked: true },
    ];
    commitDrawings("TESTUSDT", list);
    const before = JSON.stringify(drawingsFor("TESTUSDT"));
    toggleHidden("drawings");
    expect(getCanvasModes().hidden.drawings).toBe(true);
    toggleHidden("drawings");
    expect(getCanvasModes().hidden.drawings).toBe(false);
    expect(JSON.stringify(drawingsFor("TESTUSDT"))).toBe(before);
    toggleHidden("all");
    expect(getCanvasModes().hidden).toEqual({ drawings: true, indicators: true, positions: true });
    toggleHidden("all");
    expect(getCanvasModes().hidden).toEqual(DEFAULT_CANVAS_MODES.hidden);
    toggleLocked("indicators");
    expect(getCanvasModes().locked).toEqual({ drawings: false, indicators: true });
    toggleLocked("indicators");
  });
});

describe("stored modes", () => {
  it("keeps known flags and drops junk", () => {
    expect(normalizeCanvasModes({ hidden: { drawings: true, junk: true }, locked: { indicators: "yes" } })).toEqual(
      modes({ hidden: { drawings: true } }),
    );
  });

  it("carries over the old drawings-only hide and lock when nothing new is saved", () => {
    expect(normalizeCanvasModes(null, { allHidden: true, allLocked: true })).toEqual(modes({ hidden: { drawings: true }, locked: { drawings: true } }));
    // Once the new key exists the old flags no longer apply.
    expect(normalizeCanvasModes({ hidden: {}, locked: {} }, { allHidden: true })).toEqual(DEFAULT_CANVAS_MODES);
  });

  it("summarises what is on", () => {
    expect(canvasModesSummary(DEFAULT_CANVAS_MODES)).toBe("Everything shown and editable");
    expect(canvasModesSummary(modes({ hidden: { indicators: true, positions: true }, locked: { drawings: true } }))).toBe(
      "Hidden: Indicators, Positions & orders · Locked: Drawings",
    );
  });
});
