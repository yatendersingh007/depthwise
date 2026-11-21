import { describe, expect, it } from "vitest";
import { applyScreen, DEFAULT_STATE, matches, nextSort, parseState, PRESETS, type Condition } from "./screens";
import type { ScreenerRow } from "./types";

const row = (symbol: string, o: Partial<ScreenerRow> = {}): ScreenerRow => ({
  symbol,
  base: symbol.replace(/USDT$/, ""),
  price: 1,
  changePct: 0,
  quoteVolume: 5e6,
  high: 1,
  low: 1,
  fromHighPct: 0,
  fromLowPct: 0,
  volatility: 1,
  rsi1h: 50,
  rsi4h: 50,
  trend1h: "flat",
  trend4h: "flat",
  volSpike: 1,
  spark: [],
  ...o,
});

const preset = (id: string) => PRESETS.find((p) => p.id === id)!;

describe("matches", () => {
  it("scales volume conditions typed in millions", () => {
    const c: Condition = { id: "1", field: "quoteVolume", op: ">=", value: 2 };
    expect(matches(row("A", { quoteVolume: 2e6 }), c)).toBe(true);
    expect(matches(row("A", { quoteVolume: 1.9e6 }), c)).toBe(false);
  });
  it("never matches a missing value", () => {
    expect(matches(row("A", { rsi1h: null }), { id: "1", field: "rsi1h", op: "<=", value: 30 })).toBe(false);
    expect(matches(row("A"), { id: "1", field: "fundingRate", op: ">=", value: -1 })).toBe(false);
  });
  it("compares trends", () => {
    expect(matches(row("A", { trend1h: "up" }), { id: "1", field: "trend1h", op: "is", value: "up" })).toBe(true);
    expect(matches(row("A", { trend1h: null }), { id: "1", field: "trend1h", op: "is", value: "up" })).toBe(false);
  });
});

describe("applyScreen", () => {
  const rows = [
    row("AAAUSDT", { changePct: 5, rsi1h: 25, volSpike: 3 }),
    row("BBBUSDT", { changePct: 12, rsi1h: null, fromHighPct: -0.5, trend1h: "up" }),
    row("CCCUSDT", { changePct: -4, rsi1h: 18, quoteVolume: 1e5 }),
    row("DDDUSDT", { changePct: 1, rsi1h: 29 }),
  ];

  it("runs the presets", () => {
    expect(applyScreen(rows, preset("preset:gainers")).map((r) => r.symbol)).toEqual(["BBBUSDT", "AAAUSDT", "DDDUSDT"]);
    expect(applyScreen(rows, preset("preset:oversold")).map((r) => r.symbol)).toEqual(["AAAUSDT", "DDDUSDT"]);
    expect(applyScreen(rows, preset("preset:spikes")).map((r) => r.symbol)).toEqual(["AAAUSDT"]);
    expect(applyScreen(rows, preset("preset:breakouts")).map((r) => r.symbol)).toEqual(["BBBUSDT"]);
  });

  it("puts missing values last in either direction", () => {
    const asc = applyScreen(rows, { conditions: [], sort: { key: "rsi1h", dir: "asc" } }).map((r) => r.symbol);
    const desc = applyScreen(rows, { conditions: [], sort: { key: "rsi1h", dir: "desc" } }).map((r) => r.symbol);
    expect(asc).toEqual(["CCCUSDT", "AAAUSDT", "DDDUSDT", "BBBUSDT"]);
    expect(desc).toEqual(["DDDUSDT", "AAAUSDT", "CCCUSDT", "BBBUSDT"]);
  });

  it("filters by search text", () => {
    expect(applyScreen(rows, preset("preset:all"), " ccc ").map((r) => r.symbol)).toEqual(["CCCUSDT"]);
  });
});

describe("nextSort", () => {
  it("flips the same column and starts new ones descending", () => {
    expect(nextSort({ key: "rsi1h", dir: "desc" }, "rsi1h")).toEqual({ key: "rsi1h", dir: "asc" });
    expect(nextSort({ key: "rsi1h", dir: "asc" }, "changePct")).toEqual({ key: "changePct", dir: "desc" });
    expect(nextSort({ key: "rsi1h", dir: "asc" }, "symbol")).toEqual({ key: "symbol", dir: "asc" });
  });
});

describe("parseState", () => {
  it("falls back to defaults for garbage", () => {
    expect(parseState(null)).toEqual(DEFAULT_STATE);
    expect(parseState({ saved: "x", activeId: 3 })).toEqual(DEFAULT_STATE);
  });
  it("keeps valid saved screens and drops invalid conditions", () => {
    const state = parseState({
      saved: [
        {
          id: "s1",
          name: "Mine",
          conditions: [
            { id: "a", field: "rsi4h", op: "<=", value: 40 },
            { id: "b", field: "nope", op: ">=", value: 1 },
            { id: "c", field: "trend4h", op: "is", value: "sideways" },
          ],
          sort: { key: "rsi4h", dir: "asc" },
        },
        { id: "preset:all", name: "Spoof", conditions: [], sort: { key: "price", dir: "asc" } },
      ],
      activeId: "s1",
    });
    expect(state.saved).toHaveLength(1);
    expect(state.saved[0].conditions).toEqual([{ id: "a", field: "rsi4h", op: "<=", value: 40 }]);
    expect(state.activeId).toBe("s1");
    expect(state.draft.sort).toEqual({ key: "rsi4h", dir: "asc" });
  });
});
