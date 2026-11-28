import { describe, expect, it } from "vitest";
import { clampFocus, restoreLayoutFocus, storedObject } from "./workspace";

describe("restoring the saved workspace", () => {
  it("treats a stored null (or any non-object) as nothing saved", () => {
    for (const raw of [null, undefined, "x", 7, true, [1, 2]]) {
      expect(storedObject(raw)).toEqual({});
      const r = restoreLayoutFocus(storedObject(raw));
      expect(r).toEqual({ layout: "1", count: 1, active: 0 });
    }
  });

  it("keeps a plain saved object", () => {
    expect(storedObject({ active: 2 })).toEqual({ active: 2 });
  });

  it("never yields a focus outside the layout, whatever was saved", () => {
    const layout = "4";
    for (const active of [-1, 1.5, NaN, Infinity, -Infinity, 1e308, Number.MAX_SAFE_INTEGER + 2, "2", null, {}, undefined]) {
      const r = restoreLayoutFocus({ layout, active });
      expect(r.count).toBe(4);
      expect(Number.isInteger(r.active)).toBe(true);
      expect(r.active).toBeGreaterThanOrEqual(0);
      expect(r.active).toBeLessThanOrEqual(3);
    }
  });

  it("clamps specific cases", () => {
    expect(clampFocus(-1, 4)).toBe(0);
    expect(clampFocus(1.5, 4)).toBe(0);
    expect(clampFocus(NaN, 4)).toBe(0);
    expect(clampFocus(1e308, 4)).toBe(3);
    expect(clampFocus(2, 4)).toBe(2);
    expect(clampFocus(9, 1)).toBe(0);
  });

  it("falls back to the single-chart layout for an unknown layout", () => {
    expect(restoreLayoutFocus({ layout: "nope", active: 3 })).toEqual({ layout: "1", count: 1, active: 0 });
  });
});
