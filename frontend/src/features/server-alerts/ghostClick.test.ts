import { describe, expect, it } from "vitest";
import { GHOST_CLICK_MS, isGhostClick } from "./ghostClick";

describe("isGhostClick", () => {
  it("drops the click that trails the tap which opened the sheet", () => {
    expect(isGhostClick(1000, 1000)).toBe(true);
    expect(isGhostClick(1000, 1000 + GHOST_CLICK_MS - 1)).toBe(true);
  });
  it("lets later, deliberate presses through", () => {
    expect(isGhostClick(1000, 1000 + GHOST_CLICK_MS)).toBe(false);
    expect(isGhostClick(null, 5)).toBe(false);
  });
});
