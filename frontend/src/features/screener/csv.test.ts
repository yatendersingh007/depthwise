import { describe, expect, it } from "vitest";
import { csvField, csvFileName, toCsv } from "./csv";
import type { ScreenerRow } from "./types";

const row = (symbol: string, o: Partial<ScreenerRow> = {}): ScreenerRow => ({
  symbol,
  base: symbol.replace(/USDT$/, ""),
  price: 1.5,
  changePct: -2.25,
  quoteVolume: 12_500_000,
  high: 2,
  low: 1,
  fromHighPct: -25,
  fromLowPct: 50,
  volatility: 3.2,
  rsi1h: 41.5,
  rsi4h: null,
  trend1h: "up",
  trend4h: null,
  volSpike: 1.2,
  spark: [1, 1.25, 1.5],
  ...o,
});

describe("CSV export", () => {
  it("has the visible columns in their visible order, Pair first, raw numbers", () => {
    const csv = toCsv([row("AAAUSDT"), row("BBBUSDT", { price: 3, rsi1h: null })], ["rsi1h", "price", "trend1h", "quoteVolume"]);
    expect(csv.split("\r\n")).toEqual([
      "Pair,RSI 1h,Price (USDT),EMA trend 1h,24h volume (USDT)",
      "AAAUSDT,41.5,1.5,up,12500000",
      "BBBUSDT,,3,up,12500000",
      "",
    ]);
  });

  it("exports the sparkline as its closes and units in headers", () => {
    const csv = toCsv([row("AAAUSDT")], ["spark", "changePct", "volSpike", "openInterestUsd"]);
    expect(csv.split("\r\n")[0]).toBe("Pair,24h hourly closes,24h change (%),Volume spike (×),Open interest (USD)");
    expect(csv.split("\r\n")[1]).toBe("AAAUSDT,1 1.25 1.5,-2.25,1.2,");
  });

  it("quotes fields that need it", () => {
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField("a\nb")).toBe('"a\nb"');
    expect(csvField(NaN)).toBe("");
    expect(csvField(null)).toBe("");
    expect(csvField(0)).toBe("0");
  });

  it("names the file after the scan and the UTC time", () => {
    expect(csvFileName("Top gainers!", Date.UTC(2026, 10, 22, 14, 5))).toBe("depthbeam-scan-top-gainers-20261122-1405.csv");
    expect(csvFileName("★★", 0)).toBe("depthbeam-scan-scan-19700101-0000.csv");
  });
});
