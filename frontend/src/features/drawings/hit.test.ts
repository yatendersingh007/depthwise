import { describe, expect, it } from "vitest";
import { chartPalette } from "@/lib/theme";
import { handlesOf, hitDrawing } from "./hit";
import type { Anchor, Drawing, DrawingType } from "./model";
import type { View } from "./screen";

/** A 500x300 pane where x = time and y = 300 - price, one bar per time unit. */
function view(patch: Partial<View> = {}): View {
  return {
    width: 500,
    height: 300,
    plot: { x: 0, y: 0, w: 500, h: 300 },
    x: (t) => t,
    y: (p) => 300 - p,
    pt: (a) => ({ x: a.time, y: 300 - a.price }),
    logical: (t) => t,
    format: (p) => p.toFixed(2),
    candles: [],
    step: 1,
    palette: chartPalette(),
    tick: 0.01,
    boxes: new Map(),
    ...patch,
  };
}

const at = (time: number, price: number): Anchor => ({ time, price });
const drawing = (type: DrawingType, ...points: Anchor[]): Drawing => ({ id: type, type, points });

describe("hitDrawing", () => {
  const v = view();

  it("hits a trend line near the segment and misses it farther away", () => {
    const d = drawing("trend", at(100, 100), at(200, 200));
    expect(hitDrawing(d, { x: 150, y: 152 }, v)).toEqual({ kind: "body" });
    expect(hitDrawing(d, { x: 150, y: 170 }, v)).toBeNull();
    expect(hitDrawing(d, { x: 250, y: 50 }, v)).toBeNull(); // past the end of a plain segment
  });

  it("prefers a handle over the body", () => {
    const d = drawing("trend", at(100, 100), at(200, 200));
    expect(hitDrawing(d, { x: 102, y: 201 }, v)).toEqual({ kind: "handle", index: 0 });
    expect(hitDrawing(d, { x: 199, y: 99 }, v)).toEqual({ kind: "handle", index: 1 });
  });

  it("hits a horizontal line anywhere along the pane", () => {
    const d = drawing("hline", at(0, 120));
    expect(hitDrawing(d, { x: 20, y: 183 }, v)).toEqual({ kind: "body" });
    expect(hitDrawing(d, { x: 20, y: 160 }, v)).toBeNull();
  });

  it("hits inside a rectangle and misses outside it", () => {
    const d = drawing("rect", at(100, 200), at(200, 100));
    expect(hitDrawing(d, { x: 150, y: 150 }, v)).toEqual({ kind: "body" });
    expect(hitDrawing(d, { x: 300, y: 150 }, v)).toBeNull();
  });

  it("hits a text drawing only through its painted box", () => {
    const d = drawing("text", at(50, 50));
    expect(hitDrawing(d, { x: 52, y: 250 }, v)).toBeNull();
    const boxed = view({ boxes: new Map([["text", { x: 46, y: 240, w: 60, h: 20 }]]) });
    expect(hitDrawing(d, { x: 52, y: 250 }, boxed)).toEqual({ kind: "body" });
  });

  it("hits a zero-height Fib on its single level and nowhere else", () => {
    const d = drawing("fib", at(100, 150), at(200, 150));
    expect(hitDrawing(d, { x: 150, y: 152 }, v)).toEqual({ kind: "body" });
    expect(hitDrawing(d, { x: 150, y: 120 }, v)).toBeNull();
    expect(hitDrawing(d, { x: 300, y: 150 }, v)).toBeNull();
  });

  it("hits a zero-height range along its flat edge", () => {
    for (const type of ["priceRange", "measure"] as const) {
      const d = drawing(type, at(100, 150), at(200, 150));
      expect(hitDrawing(d, { x: 150, y: 153 }, v)).toEqual({ kind: "body" });
      expect(hitDrawing(d, { x: 150, y: 170 }, v)).toBeNull();
    }
  });

  it("hits a trade planner between its target and stop", () => {
    const d = drawing("long", at(100, 150), at(160, 200), at(160, 120));
    expect(hitDrawing(d, { x: 130, y: 130 }, v)).toEqual({ kind: "body" });
    expect(hitDrawing(d, { x: 130, y: 60 }, v)).toBeNull();
  });
});

describe("handlesOf", () => {
  const v = view();

  it("gives a box its four corners, inverted anchors included", () => {
    const d = drawing("rect", at(200, 100), at(100, 200));
    expect(handlesOf(d, v).map((h) => h.pt)).toEqual([
      { x: 200, y: 200 },
      { x: 100, y: 100 },
      { x: 200, y: 100 },
      { x: 100, y: 200 },
    ]);
  });

  it("gives the trade planner entry, target, stop and end handles", () => {
    const d = drawing("short", at(100, 150), at(160, 120), at(160, 180));
    expect(handlesOf(d, v)).toEqual([
      { index: 0, pt: { x: 100, y: 150 } },
      { index: 1, pt: { x: 100, y: 180 } },
      { index: 2, pt: { x: 100, y: 120 } },
      { index: 3, pt: { x: 160, y: 150 } },
    ]);
  });

  it("has none for freehand, text and notes", () => {
    for (const type of ["brush", "highlighter", "text", "note", "priceLabel"] as const) expect(handlesOf(drawing(type, at(1, 1), at(2, 2)), v)).toEqual([]);
  });

  it("places a horizontal line's handle mid-pane and skips points off the data", () => {
    expect(handlesOf(drawing("hline", at(0, 100)), v)).toEqual([{ index: 0, pt: { x: 250, y: 200 } }]);
    const off = view({ pt: () => null });
    expect(handlesOf(drawing("trend", at(1, 1), at(2, 2)), off)).toEqual([]);
  });
});
