import { describe, expect, it } from "vitest";
import { MAX_INSET_SHARE, placeLabel, plotRect, shiftInto, topInset } from "./plot";

describe("topInset", () => {
  it("reserves the legend height (plus a gap) in a crowded grid cell", () => {
    expect(topInset(true, 50, 330)).toBe(54);
  });

  it("reserves nothing for a single chart, or before the legend is measured", () => {
    expect(topInset(false, 50, 330)).toBe(0);
    expect(topInset(true, 0, 330)).toBe(0);
    expect(topInset(true, 50, 0)).toBe(0);
  });

  it("never takes more than 30% of the pane", () => {
    expect(topInset(true, 300, 200)).toBe(Math.round(200 * MAX_INSET_SHARE));
  });
});

describe("plotRect", () => {
  it("is the pane below the inset", () => {
    expect(plotRect(480, 300, 54)).toEqual({ x: 0, y: 54, w: 480, h: 246 });
  });

  it("clamps a bad inset and an empty pane", () => {
    expect(plotRect(480, 300, -5)).toEqual({ x: 0, y: 0, w: 480, h: 300 });
    expect(plotRect(480, 40, 90)).toEqual({ x: 0, y: 40, w: 480, h: 0 });
    expect(plotRect(-1, 0, 0)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });
});

describe("shiftInto", () => {
  const plot = { x: 0, y: 50, w: 400, h: 250 };

  it("leaves a box that fits", () => {
    expect(shiftInto({ x: 20, y: 80, w: 100, h: 14 }, plot)).toEqual({ dx: 0, dy: 0 });
  });

  it("moves a box in from each side", () => {
    expect(shiftInto({ x: 350, y: 80, w: 100, h: 14 }, plot)).toEqual({ dx: -52, dy: 0 });
    expect(shiftInto({ x: -30, y: 80, w: 100, h: 14 }, plot)).toEqual({ dx: 32, dy: 0 });
    expect(shiftInto({ x: 20, y: 10, w: 100, h: 14 }, plot)).toEqual({ dx: 0, dy: 42 });
    expect(shiftInto({ x: 20, y: 295, w: 100, h: 14 }, plot)).toEqual({ dx: 0, dy: -11 });
  });

  it("pins a box wider than the plot to the left edge", () => {
    expect(shiftInto({ x: 100, y: 80, w: 500, h: 14 }, plot).dx).toBe(-98);
  });
});

describe("placeLabel", () => {
  const plot = { x: 0, y: 54, w: 400, h: 246 };
  const size = { w: 120, h: 13 };

  it("keeps a label that is already inside", () => {
    expect(placeLabel({ x: 10, y: 148, lineY: 150 }, size, "left", "bottom", plot)).toEqual({ x: 10, y: 148, baseline: "bottom" });
  });

  it("flips a label under its line when it would cross the top (the header)", () => {
    // Sits 2px above a line at y=58: its top would be at 43, inside the header zone.
    const spot = placeLabel({ x: 10, y: 56, lineY: 58 }, size, "left", "bottom", plot);
    expect(spot).toEqual({ x: 10, y: 60, baseline: "top" });
  });

  it("flips a label above its line near the bottom edge", () => {
    expect(placeLabel({ x: 10, y: 298, lineY: 296 }, size, "left", "top", plot)).toEqual({ x: 10, y: 294, baseline: "bottom" });
  });

  it("slides a label in from the right edge, honouring its alignment", () => {
    expect(placeLabel({ x: 395, y: 148, lineY: 150 }, size, "left", "bottom", plot)?.x).toBe(278);
    expect(placeLabel({ x: 5, y: 148, lineY: 150 }, size, "right", "bottom", plot)?.x).toBe(122);
  });

  it("drops a label whose line is outside the plot", () => {
    expect(placeLabel({ x: 10, y: 20, lineY: 22 }, size, "left", "bottom", plot)).toBeNull();
    expect(placeLabel({ x: 10, y: 320, lineY: 322 }, size, "left", "bottom", plot)).toBeNull();
  });

  it("never returns a label outside the plot", () => {
    for (let y = 54; y <= 300; y += 7) {
      for (const x of [-50, 0, 200, 399, 500]) {
        const s = placeLabel({ x, y: y - 2, lineY: y }, size, "left", "bottom", plot)!;
        const top = s.baseline === "bottom" ? s.y - size.h : s.y;
        expect(top).toBeGreaterThanOrEqual(plot.y);
        expect(top + size.h).toBeLessThanOrEqual(plot.y + plot.h);
        expect(s.x).toBeGreaterThanOrEqual(0);
        expect(s.x + size.w).toBeLessThanOrEqual(plot.w);
      }
    }
  });
});
