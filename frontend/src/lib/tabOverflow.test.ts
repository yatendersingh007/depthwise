import { describe, expect, it } from "vitest";
import { clippedTabs, scrollToReveal } from "./tabOverflow";

describe("clippedTabs", () => {
  const strip = { left: 100, right: 400 };
  it("lists tabs cut off at either edge", () => {
    const tabs = [
      { id: "a", left: 60, right: 140 }, // starts before the strip
      { id: "b", left: 140, right: 250 },
      { id: "c", left: 250, right: 399 },
      { id: "d", left: 390, right: 480 }, // runs past the end
      { id: "e", left: 480, right: 560 },
    ];
    expect(clippedTabs(strip, tabs)).toEqual(["a", "d", "e"]);
  });

  it("tolerates sub-pixel rounding at the edges", () => {
    expect(clippedTabs(strip, [{ id: "a", left: 98.5, right: 401.5 }])).toEqual([]);
    expect(clippedTabs(strip, [{ id: "a", left: 98.5, right: 403 }])).toEqual(["a"]);
  });

  it("is empty when everything fits", () => {
    expect(clippedTabs(strip, [])).toEqual([]);
    expect(clippedTabs(strip, [{ id: "a", left: 100, right: 400 }])).toEqual([]);
  });
});

describe("scrollToReveal", () => {
  it("scrolls back for a tab left of the view", () => {
    expect(scrollToReveal(200, 300, 150, 60)).toBe(150);
    expect(scrollToReveal(200, 300, 150, 60, 20)).toBe(130);
    expect(scrollToReveal(10, 300, 5, 60, 20)).toBe(0);
  });

  it("scrolls on for a tab right of the view", () => {
    expect(scrollToReveal(0, 300, 280, 60)).toBe(40);
    expect(scrollToReveal(0, 300, 280, 60, 20)).toBe(60);
  });

  it("leaves a visible tab alone", () => {
    expect(scrollToReveal(0, 300, 100, 60)).toBeNull();
    expect(scrollToReveal(0, 300, 0, 300)).toBeNull();
  });
});
