import { describe, expect, it } from "vitest";
import { parseSavedStrategies } from "./savedStrategies";

describe("parseSavedStrategies", () => {
  it.each([
    ["null", null],
    ["an object", { name: "x" }],
    ["a string", "x"],
    ["a number", 7],
  ])("returns an empty list for %s", (_name, raw) => {
    expect(parseSavedStrategies(raw)).toEqual([]);
  });

  it("keeps entries with a string name and drops null and wrong-typed ones", () => {
    const raw = [{ name: "EMA cross" }, null, 3, "x", [], { name: 5 }, {}, { name: "RSI dip", extra: 1 }];
    expect(parseSavedStrategies(raw).map((s) => s.name)).toEqual(["EMA cross", "RSI dip"]);
  });
});
