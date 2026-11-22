import { describe, expect, it } from "vitest";
import { clampShiftX } from "./popover";

describe("clampShiftX", () => {
  it("leaves a popup that fits alone", () => {
    expect(clampShiftX(100, 380, 1440)).toBe(0);
  });

  it("pulls a popup that opens off the left edge back on screen", () => {
    // The phone case: a right-aligned 280px chooser whose trigger sits near the left.
    expect(clampShiftX(-168, 112, 390)).toBe(176);
  });

  it("pushes a popup that runs off the right edge back in", () => {
    expect(clampShiftX(300, 580, 390)).toBe(-198);
  });

  it("keeps the start of a popup wider than the screen readable", () => {
    expect(clampShiftX(20, 420, 390)).toBe(-12);
  });
});
