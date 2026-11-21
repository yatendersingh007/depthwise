import { describe, expect, it } from "vitest";
import { rewindReserve } from "./reserve";

describe("rewindReserve", () => {
  it("reserves down from the highest docked element, so a wrapped transport never covers the chart", () => {
    // One-line transport (46px + 5px margin) in a 600px cell.
    expect(rewindReserve(600, [549])).toBe(54);
    // Wrapped onto three lines on a phone, with the badge docked above it.
    expect(rewindReserve(844, [729, 700])).toBe(147);
  });
  it("ignores missing or off-cell elements", () => {
    expect(rewindReserve(600, [])).toBe(0);
    expect(rewindReserve(600, [Number.NaN, 700])).toBe(0);
  });
});
