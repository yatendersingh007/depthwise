import { describe, expect, it } from "vitest";
import { rovingIndex, rovingStop } from "./a11y";

describe("rovingIndex", () => {
  it("moves and wraps on the axis keys", () => {
    expect(rovingIndex("ArrowDown", 0, 3)).toBe(1);
    expect(rovingIndex("ArrowDown", 2, 3)).toBe(0);
    expect(rovingIndex("ArrowUp", 0, 3)).toBe(2);
    expect(rovingIndex("ArrowRight", 1, 3, "horizontal")).toBe(2);
    expect(rovingIndex("ArrowLeft", 0, 3, "horizontal")).toBe(2);
  });

  it("jumps with Home/End", () => {
    expect(rovingIndex("Home", 2, 4)).toBe(0);
    expect(rovingIndex("End", 0, 4)).toBe(3);
  });

  it("enters a menu from nothing focused", () => {
    expect(rovingIndex("ArrowDown", -1, 3)).toBe(0);
    expect(rovingIndex("ArrowUp", -1, 3)).toBe(2);
  });

  it("ignores other keys, the other axis, and empty lists", () => {
    expect(rovingIndex("Enter", 0, 3)).toBeNull();
    expect(rovingIndex("ArrowRight", 0, 3)).toBeNull();
    expect(rovingIndex("ArrowDown", 0, 0)).toBeNull();
  });
});

describe("rovingStop", () => {
  it("keeps the remembered stop while it is still listed", () => {
    expect(rovingStop(["a", "b", "c"], "b")).toBe("b");
  });

  it("falls back to the first item when the remembered one is gone or unset", () => {
    expect(rovingStop(["a", "b"], "z")).toBe("a");
    expect(rovingStop(["a", "b"], null)).toBe("a");
  });

  it("is null for an empty list", () => {
    expect(rovingStop([], "a")).toBeNull();
  });
});
