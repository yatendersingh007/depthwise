import { describe, expect, it } from "vitest";
import { INDICATORS, matchIndicators } from "@/lib/indicatorCatalog";

const top = (q: string) => matchIndicators(q)[0]?.def.type;

describe("indicator search", () => {
  it("ranks the indicator a common acronym names first", () => {
    expect(top("rsi")).toBe("rsi");
    expect(top("RSI")).toBe("rsi");
    expect(top("bb")).toBe("bb");
    expect(top("macd")).toBe("macd");
    expect(top("vwap")).toBe("vwap");
    expect(top("atr")).toBe("atr");
    expect(top("obv")).toBe("obv");
  });

  it("puts RSI ahead of Ichimoku and Stochastic RSI for 'rsi'", () => {
    const order = matchIndicators("rsi").map((m) => m.def.type);
    expect(order.indexOf("rsi")).toBeLessThan(order.indexOf("stochRsi"));
    if (order.includes("ichimoku")) expect(order.indexOf("rsi")).toBeLessThan(order.indexOf("ichimoku"));
  });

  it("matches name prefixes, words and keywords, and needs every word to match", () => {
    expect(top("bollinger")).toBe("bb");
    expect(top("relative strength")).toBe("rsi");
    expect(matchIndicators("bands").some((m) => m.def.type === "bb")).toBe(true);
    expect(matchIndicators("money flow").map((m) => m.def.type)).toContain("mfi");
    expect(matchIndicators("zzqx")).toEqual([]);
  });

  it("tolerates a loose spelling at the lowest rank", () => {
    expect(matchIndicators("bolngr").map((m) => m.def.type)).toContain("bb");
  });

  it("highlights the matched part of the name", () => {
    const rsi = matchIndicators("rsi").find((m) => m.def.type === "rsi")!;
    // Acronym match: the initials R, S, I of "Relative Strength Index".
    expect(rsi.highlight).toEqual([
      [0, 1],
      [9, 10],
      [18, 19],
    ]);
    const bb = matchIndicators("boll").find((m) => m.def.type === "bb")!;
    expect(bb.highlight).toEqual([[0, 4]]);
  });

  it("returns everything in catalog order for an empty query", () => {
    expect(matchIndicators("  ").map((m) => m.def.type)).toEqual(INDICATORS.map((d) => d.type));
  });
});
