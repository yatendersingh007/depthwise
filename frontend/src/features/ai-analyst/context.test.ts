import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { contextIndicators } from "./api";
import { dataUsedLine } from "./dataUsed";
import type { RangeSelection } from "./store";
import { buildContext, retryRequest } from "./useCopilot";

const range: RangeSelection = { symbol: "BTCUSDT", interval: "1h", from: 1_700_000_000, to: 1_700_036_000, bars: 11, changePct: 1.2, high: 1, low: 0 };

describe("analyst request context", () => {
  it("sends symbol, timeframe, visible bars and active indicators for 'Describe this setup'", () => {
    const { context, used } = buildContext("BTCUSDT", "1h", null, { visible: { from: 1, to: 2 }, indicators: ["EMA 50", "RSI 14"] });
    expect(context).toEqual({ symbol: "BTCUSDT", interval: "1h", visible: { from: 1, to: 2 }, indicators: ["EMA 50", "RSI 14"] });
    expect(used.visible).toEqual({ from: 1, to: 2 });
  });

  it("prefers a selected range over the visible bars, and ignores a range from another chart", () => {
    expect(buildContext("BTCUSDT", "1h", range, { visible: { from: 1, to: 2 } }).context).toEqual({
      symbol: "BTCUSDT",
      interval: "1h",
      range: { from: range.from, to: range.to },
      indicators: [],
    });
    expect(buildContext("ETHUSDT", "1h", range).context.range).toBeUndefined();
    expect(buildContext("BTCUSDT", "4h", range).context.range).toBeUndefined();
  });

  it("keeps only indicator labels the server accepts", () => {
    expect(contextIndicators(["EMA 50 #2", " BB 20 2.5 HL/2 ", "</x> evil", "%R 14", "A/D"])).toEqual(["EMA 50 #2", "BB 20 2.5 HL/2", "%R 14", "A/D"]);
    expect(contextIndicators(Array.from({ length: 60 }, (_, i) => `SMA ${i + 1}`))).toHaveLength(40);
  });

  it("describes the data an answer used", () => {
    const { used } = buildContext("BTCUSDT", "1h", range, { indicators: ["EMA 50"] });
    const line = dataUsedLine(used, [{ name: "get_klines" }, { name: "compute_indicators" }, { name: "get_klines" }], () => "1H");
    expect(line).toMatch(/^BTCUSDT · 1H · range .+ → .+ \(11 bars\) · EMA 50 · tools: klines, indicators$/);
    const many = buildContext("BTCUSDT", "1h", null, { indicators: ["A", "B", "C", "D"] }).used;
    expect(dataUsedLine(many, [], () => "1H")).toBe("BTCUSDT · 1H · 4 indicators");
  });
});

describe("analyst naming", () => {
  it("shows no 'Copilot' in any user-visible string", () => {
    const dir = fileURLToPath(new URL(".", import.meta.url));
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".tsx"))) {
      const src = readFileSync(dir + file, "utf8");
      // JSX text and string literals. Identifiers (useCopilot), module paths and lowercase ids
      // (the "ai-copilot" tab id kept for saved layouts) are internal, not UI copy.
      const visible = [...src.matchAll(/>([^<>{}]*)</g), ...src.matchAll(/"([^"\n]*)"|`([^`\n]*)`/g)].map((m) => m[1] ?? m[2] ?? "");
      expect(visible.filter((s) => /Copilot/.test(s) && !/^\.\/(useCopilot|CopilotPanel)$/.test(s)), file).toEqual([]);
    }
  });
});

describe("analyst retry", () => {
  const failed = { used: { symbol: "BTCUSDT", interval: "1m" as const, indicators: ["EMA 50"], visible: { from: 100, to: 200 } } };

  it("reuses the first attempt's visible window on the same chart", () => {
    expect(retryRequest(failed, {}, "BTCUSDT", "1m", null, { from: 5, to: 6 })).toEqual({ range: null, extras: { indicators: ["EMA 50"], visible: { from: 100, to: 200 } } });
  });

  it("sends the current visible bars, not the old window, after the symbol or timeframe changed", () => {
    const req = retryRequest(failed, {}, "ETHUSDT", "1d", null, { from: 5, to: 6 });
    expect(req.extras.visible).toEqual({ from: 5, to: 6 });
    expect(buildContext("ETHUSDT", "1d", req.range, req.extras).context.visible).toEqual({ from: 5, to: 6 });
    expect(retryRequest(failed, {}, "ETHUSDT", "1d", null).extras.visible).toBeUndefined();
  });

  it("prefers a current selection over visible bars on another chart", () => {
    const eth: RangeSelection = { ...range, symbol: "ETHUSDT", interval: "1d" };
    expect(retryRequest(failed, {}, "ETHUSDT", "1d", eth, { from: 5, to: 6 })).toEqual({ range: eth, extras: { indicators: ["EMA 50"], visible: undefined } });
  });
});
