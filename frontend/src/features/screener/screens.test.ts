import { describe, expect, it } from "vitest";
import {
  anchoredScrollTop,
  applyScreen,
  changedCells,
  conditionLabel,
  DEFAULT_STATE,
  FIELD_GROUPS,
  matches,
  nextSort,
  NUMERIC_FIELDS,
  parseState,
  PRESETS,
  recordDraft,
  redoDraft,
  rowWindow,
  TREND_FIELDS,
  undoDraft,
  withOp,
  EMPTY_HISTORY,
  type Condition,
  type Draft,
} from "./screens";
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

  it("cycles desc → asc → the scan's own sort", () => {
    const fallback = { key: "quoteVolume" as const, dir: "desc" as const };
    let s = nextSort(fallback, "rsi1h", fallback);
    expect(s).toEqual({ key: "rsi1h", dir: "desc" });
    s = nextSort(s, "rsi1h", fallback);
    expect(s).toEqual({ key: "rsi1h", dir: "asc" });
    s = nextSort(s, "rsi1h", fallback);
    expect(s).toEqual(fallback);
  });

  it("names cycle asc → desc → default", () => {
    const fallback = { key: "changePct" as const, dir: "desc" as const };
    expect(nextSort({ key: "symbol", dir: "asc" }, "symbol", fallback)).toEqual({ key: "symbol", dir: "desc" });
    expect(nextSort({ key: "symbol", dir: "desc" }, "symbol", fallback)).toEqual(fallback);
  });

  it("on the scan's own sort column it just toggles", () => {
    const fallback = { key: "rsi1h" as const, dir: "asc" as const };
    expect(nextSort({ key: "rsi1h", dir: "asc" }, "rsi1h", fallback)).toEqual({ key: "rsi1h", dir: "desc" });
    expect(nextSort({ key: "rsi1h", dir: "desc" }, "rsi1h", fallback)).toEqual({ key: "rsi1h", dir: "asc" });
  });
});

describe("between / outside", () => {
  const between: Condition = { id: "1", field: "rsi1h", op: "between", value: 30, value2: 70 };
  const outside: Condition = { id: "2", field: "rsi1h", op: "outside", value: 30, value2: 70 };

  it("between is inclusive", () => {
    expect(matches(row("A", { rsi1h: 30 }), between)).toBe(true);
    expect(matches(row("A", { rsi1h: 50 }), between)).toBe(true);
    expect(matches(row("A", { rsi1h: 70 }), between)).toBe(true);
    expect(matches(row("A", { rsi1h: 29.9 }), between)).toBe(false);
    expect(matches(row("A", { rsi1h: 70.1 }), between)).toBe(false);
  });

  it("outside excludes the bounds", () => {
    expect(matches(row("A", { rsi1h: 25 }), outside)).toBe(true);
    expect(matches(row("A", { rsi1h: 75 }), outside)).toBe(true);
    expect(matches(row("A", { rsi1h: 30 }), outside)).toBe(false);
    expect(matches(row("A", { rsi1h: 50 }), outside)).toBe(false);
  });

  it("accepts the bounds in either order and scales typed units", () => {
    expect(matches(row("A", { rsi1h: 50 }), { ...between, value: 70, value2: 30 })).toBe(true);
    const vol: Condition = { id: "3", field: "quoteVolume", op: "between", value: 1, value2: 3 };
    expect(matches(row("A", { quoteVolume: 2e6 }), vol)).toBe(true);
    expect(matches(row("A", { quoteVolume: 4e6 }), vol)).toBe(false);
  });

  it("never matches a missing value", () => {
    expect(matches(row("A", { rsi1h: null }), outside)).toBe(false);
  });

  it("switching operator keeps the value and adds a second one for ranges", () => {
    const single: Condition = { id: "4", field: "changePct", op: ">=", value: 2 };
    const range = withOp(single, "between");
    expect(range).toEqual({ id: "4", field: "changePct", op: "between", value: 2, value2: 7 });
    expect(withOp(range as Extract<Condition, { op: "between" }>, "<=")).toEqual({ id: "4", field: "changePct", op: "<=", value: 2 });
  });

  it("survives storage and drops a range without its second value", () => {
    const state = parseState({
      saved: [],
      activeId: "preset:all",
      draft: {
        conditions: [between, { id: "x", field: "rsi1h", op: "outside", value: 30 }],
        sort: { key: "rsi1h", dir: "asc" },
      },
    });
    expect(state.draft.conditions).toEqual([between]);
  });
});

describe("condition chips and field groups", () => {
  it("labels conditions in one line", () => {
    expect(conditionLabel({ id: "1", field: "rsi1h", op: "<=", value: 30 })).toBe("RSI 1h ≤ 30");
    expect(conditionLabel({ id: "1", field: "quoteVolume", op: ">=", value: 1 })).toBe("24h volume ≥ 1 M USDT");
    expect(conditionLabel({ id: "1", field: "volatility", op: "between", value: 2, value2: 5 })).toBe("Volatility 24h between 2 and 5 %");
    expect(conditionLabel({ id: "1", field: "trend4h", op: "is", value: "up" })).toBe("EMA trend 4h is up");
  });

  it("groups fields as Momentum / Volatility / Liquidity, each exactly once", () => {
    expect(FIELD_GROUPS.slice(0, 3).map((g) => g.label)).toEqual(["Momentum", "Volatility", "Liquidity"]);
    const all = FIELD_GROUPS.flatMap((g) => g.fields);
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([...Object.keys(NUMERIC_FIELDS), ...Object.keys(TREND_FIELDS)].sort());
  });
});

describe("draft undo / redo", () => {
  const d = (n: number): Draft => ({ conditions: [{ id: String(n), field: "rsi1h", op: "<=", value: n }], sort: { key: "rsi1h", dir: "asc" } });

  it("steps back and forward, and a new edit drops the redo stack", () => {
    let h = recordDraft(EMPTY_HISTORY, d(1)); // 1 → 2
    h = recordDraft(h, d(2)); // 2 → 3
    const u1 = undoDraft(h, d(3))!;
    expect(u1.draft).toEqual(d(2));
    const u2 = undoDraft(u1.history, u1.draft)!;
    expect(u2.draft).toEqual(d(1));
    expect(undoDraft(u2.history, u2.draft)).toBeNull();
    const r1 = redoDraft(u2.history, u2.draft)!;
    expect(r1.draft).toEqual(d(2));
    const edited = recordDraft(r1.history, r1.draft);
    expect(edited.future).toEqual([]);
    expect(redoDraft(edited, d(9))).toBeNull();
  });
});

describe("table windowing and refresh", () => {
  it("renders only the rows in view plus overscan", () => {
    expect(rowWindow(0, 370, 37, 400, 8)).toEqual({ start: 0, end: 19 });
    expect(rowWindow(3700, 370, 37, 400, 8)).toEqual({ start: 92, end: 119 });
    expect(rowWindow(1e6, 370, 37, 400, 8)).toEqual({ start: 391, end: 400 });
    expect(rowWindow(0, 370, 37, 0)).toEqual({ start: 0, end: 0 });
    expect(rowWindow(0, 370, 37, 5)).toEqual({ start: 0, end: 5 });
  });

  it("keeps the anchored row at the same place when a refresh reorders rows", () => {
    expect(anchoredScrollTop(["A", "B", "C", "D"], ["C", "D", "A", "B"], "B", 37, 37)).toBe(111);
    expect(anchoredScrollTop(["A", "B", "C"], ["B", "A", "C"], "B", 37, 37)).toBe(0);
    expect(anchoredScrollTop(["A", "B"], ["A"], "B", 37, 37)).toBe(37);
    expect(anchoredScrollTop(["A", "B"], ["B", "A"], null, 37, 37)).toBe(37);
  });

  it("marks only cells whose value changed, never new rows", () => {
    const first = changedCells(new Map(), [row("AUSDT", { changePct: 1 })], ["changePct", "price"]);
    expect(first.changed.size).toBe(0);
    const second = changedCells(first.next, [row("AUSDT", { changePct: 2 }), row("BUSDT")], ["changePct", "price"]);
    expect([...second.changed]).toEqual(["AUSDT|changePct"]);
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
