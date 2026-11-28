import { describe, expect, it } from "vitest";
import { parseListPrefs } from "./listPrefs";

const DEFAULTS = { sort: "newest", thisSymbol: false };

describe("parseListPrefs", () => {
  it.each([
    ["null", null],
    ["an array", []],
    ["a string", "x"],
    ["a number", 7],
    ["wrong-typed fields", { sort: 3, thisSymbol: "yes" }],
    ["an unknown sort", { sort: "random" }],
  ])("falls back to the defaults for %s", (_name, raw) => {
    expect(parseListPrefs(raw)).toEqual(DEFAULTS);
  });

  it("takes valid fields", () => {
    expect(parseListPrefs({ sort: "symbol", thisSymbol: true })).toEqual({ sort: "symbol", thisSymbol: true });
  });
});
