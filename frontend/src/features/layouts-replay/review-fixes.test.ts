import { describe, expect, it } from "vitest";
import { menuRoom } from "./layouts/LinkChip";
import { drawdownText } from "./replay/ReplaySummary";

describe("Rewind summary drawdown", () => {
  it("never shows a negative zero", () => {
    expect(drawdownText(0)).toBe("0.00%");
    expect(drawdownText(-0)).toBe("0.00%");
    expect(drawdownText(0.001)).toBe("0.00%");
    expect(drawdownText(3.2)).toBe("−3.20%");
  });
});

describe("link chip menu height", () => {
  it("fits the menu into what is left of the cell", () => {
    expect(menuRoom(482, 185)).toBe(289);
  });

  it("keeps a usable minimum in a very short cell", () => {
    expect(menuRoom(200, 185)).toBe(96);
  });
});
