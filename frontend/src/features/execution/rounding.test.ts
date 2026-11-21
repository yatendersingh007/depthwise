import { describe, expect, it } from "vitest";
import { asDecimal, decimalsOf, floorToStep, roundToTick } from "./rounding";

describe("execution rounding", () => {
  it("reads step precision", () => {
    expect(decimalsOf("0.00100000")).toBe(3);
    expect(decimalsOf("1.00000000")).toBe(0);
    expect(decimalsOf("0.01")).toBe(2);
  });

  it("floors quantities to the step without float drift", () => {
    expect(floorToStep(0.0012345, "0.00001000")).toBe("0.00123");
    expect(floorToStep(0.3, "0.1")).toBe("0.3");
    expect(floorToStep(12.9, "1.00000000")).toBe("12");
    expect(floorToStep(0.123456789, "0")).toBe("0.12345679");
  });

  it("rounds prices to the nearest tick", () => {
    expect(roundToTick(65000.126, "0.01000000")).toBe("65000.13");
    expect(roundToTick(0.000123456, "0.00000010")).toBe("0.0001235");
  });

  it("accepts only positive decimal strings", () => {
    expect(asDecimal(" 1.5 ")).toBe("1.5");
    expect(asDecimal("0")).toBeNull();
    expect(asDecimal("1e3")).toBeNull();
    expect(asDecimal("-2")).toBeNull();
  });
});
