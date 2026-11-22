import { describe, expect, it } from "vitest";
import type { Drawing } from "./model";
import {
  DEFAULT_PREFS,
  RECENT_LIMIT,
  armStamp,
  commitDrawings,
  deletePreset,
  drawingsFor,
  getDrawingsState,
  isFavorite,
  moveDrawing,
  moveFavorite,
  moveItem,
  normalizePrefs,
  pushRecent,
  redo,
  renameDrawing,
  savePreset,
  setDrawingIntervals,
  setPrefs,
  setTool,
  setToolStyle,
  toggleFavorite,
  toggleIn,
  undo,
  withNewDefaults,
} from "./store";

const d = (id: string): Drawing => ({ id, type: "trend", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }] });
let n = 0;
const sym = () => `PREFS${++n}USDT`;

describe("pure list helpers", () => {
  it("keeps the last five tools, newest first, without repeats", () => {
    let list = pushRecent([], "trend");
    for (const t of ["fib", "rect", "trend", "text", "ray", "hline"] as const) list = pushRecent(list, t);
    expect(list).toEqual(["hline", "ray", "text", "trend", "rect"]);
    expect(list).toHaveLength(RECENT_LIMIT);
  });

  it("toggles an item in or out and moves items", () => {
    expect(toggleIn(["a", "b"], "c")).toEqual(["a", "b", "c"]);
    expect(toggleIn(["a", "b"], "a")).toEqual(["b"]);
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a", "b"], 0, 9)).toEqual(["b", "a"]);
    expect(moveItem(["a", "b"], 5, 0)).toEqual(["a", "b"]);
  });
});

describe("new drawings start with the user's defaults", () => {
  const prefs = { ...DEFAULT_PREFS, toolStyles: { rect: { color: "data-6", fill: 0.4 } }, stamp: "🎯", plannerFee: 0.1, qtyDecimals: 2 };

  it("fills the saved look into fields the drawing leaves unset", () => {
    const rect: Drawing = { id: "r", type: "rect", points: [], fill: 0.05 };
    expect(withNewDefaults(rect, prefs)).toMatchObject({ color: "data-6", fill: 0.05 });
    expect(withNewDefaults(d("t"), prefs).color).toBeUndefined();
  });

  it("places the chosen stamp and gives a new planner the remembered fee and decimals", () => {
    expect(withNewDefaults({ id: "s", type: "stamp", points: [] }, prefs).text).toBe("🎯");
    expect(withNewDefaults({ id: "s", type: "stamp", points: [], text: "Exit" }, prefs).text).toBe("Exit");
    expect(withNewDefaults({ id: "p", type: "long", points: [] }, prefs)).toMatchObject({ fee: 0.1, qtyDecimals: 2 });
    expect(withNewDefaults({ id: "p", type: "short", points: [] }, DEFAULT_PREFS)).toEqual({ id: "p", type: "short", points: [] });
  });
});

describe("stored prefs", () => {
  it("validates the Quick bar, Recent, pointer style and stamp", () => {
    const p = normalizePrefs({
      favorites: ["fib", "fib", "short", "nope", 3] as never,
      recent: ["trend", "ray", "fib", "rect", "text", "hline", "arrow"] as never,
      quickBar: { x: 2, y: -1 },
      quickBarHidden: true,
      cursor: "laser" as never,
      stamp: "<script>",
    });
    expect(p.favorites).toEqual(["fib", "long"]);
    expect(p.recent).toHaveLength(RECENT_LIMIT);
    expect(p.quickBar).toEqual({ x: 1, y: 0 });
    expect(p.quickBarHidden).toBe(true);
    expect(p.cursor).toBe("cross");
    expect(p.stamp).toBe(DEFAULT_PREFS.stamp);
    expect(normalizePrefs({ quickBar: { x: "a" } as never }).quickBar).toBeNull();
    expect(normalizePrefs({ cursor: "dot" }).cursor).toBe("dot");
  });

  it("keeps valid tool looks and presets only, with fields that apply to the tool", () => {
    const p = normalizePrefs({
      toolStyles: { trend: { color: "data-2", fill: 0.5, width: 99 }, nope: { color: "data-1" }, fib: { color: "data-1" } } as never,
      presets: {
        rect: [
          { id: "a", name: " Zone ", style: { color: "data-4", fill: 0.3 } },
          { id: "b", name: "", style: {} },
          { name: "no id" },
        ],
        bogus: [{ id: "x", name: "x", style: {} }],
      } as never,
    });
    expect(p.toolStyles).toEqual({ trend: { color: "data-2", width: 8 } });
    expect(p.presets).toEqual({ rect: [{ id: "a", name: "Zone", style: { color: "data-4", fill: 0.3 } }] });
  });

  it("keeps a usable fee and qty precision for new planners", () => {
    expect(normalizePrefs({ plannerFee: 0.075, qtyDecimals: 3 })).toMatchObject({ plannerFee: 0.075, qtyDecimals: 3 });
    expect(normalizePrefs({ plannerFee: -1, qtyDecimals: 2.5 })).toMatchObject({ plannerFee: 0, qtyDecimals: 4 });
  });
});

describe("Recent and the group button", () => {
  it("arming a tool records it in Recent and as its group's tool; the short side counts as the planner", () => {
    setTool("cursor");
    setTool("fibTime");
    expect(getDrawingsState().prefs.recent[0]).toBe("fibTime");
    expect(getDrawingsState().prefs.groupTool.levels).toBe("fibTime");
    setTool("short");
    expect(getDrawingsState().prefs.recent[0]).toBe("long");
    setTool("eraser");
    expect(getDrawingsState().prefs.recent[0]).toBe("long");
    setTool("measure", false); // a one-off (Shift+click) leaves Recent alone
    expect(getDrawingsState().prefs.recent[0]).toBe("long");
    setTool("cursor");
  });

  it("arms the stamp with the picked emoji", () => {
    armStamp("🐳");
    expect(getDrawingsState()).toMatchObject({ tool: "stamp", prefs: { stamp: "🐳" } });
    setTool("cursor");
  });
});

describe("Quick bar", () => {
  it("stars and un-stars tools; a new star brings a put-away bar back", () => {
    setPrefs({ favorites: [], quickBarHidden: true });
    toggleFavorite("rect");
    toggleFavorite("short");
    const p = getDrawingsState().prefs;
    expect(p.favorites).toEqual(["rect", "long"]);
    expect(p.quickBarHidden).toBe(false);
    expect(isFavorite(p, "short")).toBe(true);
    moveFavorite("long", -1);
    expect(getDrawingsState().prefs.favorites).toEqual(["long", "rect"]);
    setPrefs({ quickBarHidden: true });
    toggleFavorite("rect");
    expect(getDrawingsState().prefs).toMatchObject({ favorites: ["long"], quickBarHidden: true });
    toggleFavorite("long");
    expect(getDrawingsState().prefs.favorites).toEqual([]);
  });
});

describe("object tree edits", () => {
  it("renames as one undo step; a blank name goes back to the tool's name", () => {
    const s = sym();
    commitDrawings(s, [d("a")]);
    renameDrawing(s, "a", "  Weekly floor  ");
    expect(drawingsFor(s)[0].name).toBe("Weekly floor");
    const steps = getDrawingsState().past.length;
    renameDrawing(s, "a", "Weekly floor"); // unchanged: no step
    expect(getDrawingsState().past.length).toBe(steps);
    renameDrawing(s, "a", "   ");
    expect(drawingsFor(s)[0].name).toBeUndefined();
    undo();
    expect(drawingsFor(s)[0].name).toBe("Weekly floor");
  });

  it("reorders as one undo step", () => {
    const s = sym();
    commitDrawings(s, [d("a"), d("b"), d("c")]);
    moveDrawing(s, "a", 2);
    expect(drawingsFor(s).map((x) => x.id)).toEqual(["b", "c", "a"]);
    moveDrawing(s, "a", 2); // already there
    undo();
    expect(drawingsFor(s).map((x) => x.id)).toEqual(["a", "b", "c"]);
    redo();
    expect(drawingsFor(s).map((x) => x.id)).toEqual(["b", "c", "a"]);
  });

  it("sets the timeframes a drawing shows on", () => {
    const s = sym();
    commitDrawings(s, [d("a")]);
    setDrawingIntervals(s, "a", ["4h", "1h", "4h"]);
    expect(drawingsFor(s)[0].intervals).toEqual(["1h", "4h"]);
    setDrawingIntervals(s, "a", null);
    expect(drawingsFor(s)[0].intervals).toBeUndefined();
  });
});

describe("style presets", () => {
  it("saves, replaces by name and deletes looks per tool", () => {
    setPrefs({ presets: {} });
    const a = savePreset("rect", "Zone", { color: "data-4", fill: 0.3, dash: "dashed" });
    expect(a).not.toBeNull();
    expect(getDrawingsState().prefs.presets.rect).toEqual([{ id: a!.id, name: "Zone", style: { color: "data-4", fill: 0.3, dash: "dashed" } }]);
    const b = savePreset("rect", "zone", { color: "data-1" });
    expect(b!.id).toBe(a!.id);
    expect(getDrawingsState().prefs.presets.rect).toHaveLength(1);
    expect(savePreset("rect", "   ", {})).toBeNull();
    deletePreset("rect", a!.id);
    expect(getDrawingsState().prefs.presets.rect).toBeUndefined();
  });

  it("sets and clears the look new drawings of a tool start with", () => {
    setToolStyle("trend", { color: "data-7", width: 3, fill: 0.5 });
    expect(getDrawingsState().prefs.toolStyles.trend).toEqual({ color: "data-7", width: 3 });
    setToolStyle("trend", null);
    expect(getDrawingsState().prefs.toolStyles.trend).toBeUndefined();
  });
});
