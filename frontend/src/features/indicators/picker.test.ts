import { describe, expect, it } from "vitest";
import { INDICATOR_SOFT_LIMIT, createInstance, type IndicatorInstance } from "@/lib/indicatorModel";
import { addIndicator, applyTemplate, librarySections } from "./pickerLogic";

const many = (n: number): IndicatorInstance[] => Array.from({ length: n }, () => createInstance("sma"));

describe("indicator picker: no hard cap, soft note at 25", () => {
  it("keeps adding past 30 instances", () => {
    let list: IndicatorInstance[] = [];
    for (let i = 0; i < 40; i++) list = addIndicator(list, "ema").list;
    expect(list).toHaveLength(40);
    expect(new Set(list.map((i) => i.id)).size).toBe(40);
  });

  it("asks for the soft note exactly when the 25th instance is added", () => {
    const flags: number[] = [];
    let list: IndicatorInstance[] = [];
    for (let i = 0; i < 32; i++) {
      const r = addIndicator(list, "rsi");
      if (r.softLimit) flags.push(r.list.length);
      list = r.list;
    }
    expect(INDICATOR_SOFT_LIMIT).toBe(25);
    expect(flags).toEqual([25]);
  });

  it("applies a whole template past the old limit, in both modes", () => {
    const template = many(12);
    const added = applyTemplate(many(28), template, "add");
    expect(added.list).toHaveLength(40);
    expect(added.added).toHaveLength(12);
    expect(added.softLimit).toBe(false); // the chart was already past the soft limit
    const fromTwenty = applyTemplate(many(20), template, "add");
    expect(fromTwenty.softLimit).toBe(true);
    const replaced = applyTemplate(many(28), template, "replace");
    expect(replaced.list).toHaveLength(12);
    expect(replaced.list.every((i, k) => i.id !== template[k].id)).toBe(true);
  });

  it("gives repeated adds of one type distinct colors", () => {
    const a = addIndicator([], "ema").list;
    const b = addIndicator(a, "ema").list;
    expect(b[0].color).not.toBe(b[1].color);
  });
});

describe("library sections", () => {
  it("pins favorites on top of the All view", () => {
    const sections = librarySections("", "all", ["macd", "bb"]);
    expect(sections[0].id).toBe("favorites");
    expect(sections[0].items.map((m) => m.def.type)).toEqual(["bb", "macd"]);
    expect(sections.slice(1).some((s) => s.items.some((m) => m.def.type === "macd"))).toBe(true);
  });

  it("has no favorites section without favorites, and a ranked flat list while searching", () => {
    expect(librarySections("", "all", []).some((s) => s.id === "favorites")).toBe(false);
    const search = librarySections("rsi", "all", ["macd"]);
    expect(search).toHaveLength(1);
    expect(search[0].items[0].def.type).toBe("rsi");
    expect(librarySections("", "favorites", [])).toEqual([{ id: "results", label: "", items: [] }]);
  });
});
