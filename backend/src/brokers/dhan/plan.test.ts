import { describe, expect, it } from "vitest";
import { planState } from "./plan.js";
import { parseIstLocal } from "./time.js";

const VALIDITY = "2027-06-30 00:00:00.0";
const END = parseIstLocal(VALIDITY);
const DAY = 86_400_000;

describe("planState", () => {
  it("is ok with more than 7 days left", () => {
    expect(planState(VALIDITY, END - 8 * DAY)).toEqual({ state: "ok", days: 8 });
  });
  it("is soon at 7 days and below", () => {
    expect(planState(VALIDITY, END - 7 * DAY)).toEqual({ state: "soon", days: 7 });
    expect(planState(VALIDITY, END - 3 * DAY)).toEqual({ state: "soon", days: 3 });
  });
  it("rounds part days up", () => {
    expect(planState(VALIDITY, END - 6.5 * DAY)).toEqual({ state: "soon", days: 7 });
    expect(planState(VALIDITY, END - 1000)).toEqual({ state: "soon", days: 1 });
  });
  it("is ended at and after the end", () => {
    expect(planState(VALIDITY, END)).toEqual({ state: "ended", days: 0 });
    expect(planState(VALIDITY, END + DAY)).toEqual({ state: "ended", days: 0 });
  });
  it("is unknown when the date cannot be read", () => {
    for (const v of ["garbage", null, "", undefined]) expect(planState(v, END)).toEqual({ state: "unknown", days: 0 });
  });
});
