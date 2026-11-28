import { describe, expect, it } from "vitest";
import {
  anchoredScrollTop,
  applyQuick,
  applyScreen,
  changedCells,
  COLUMN_IDS,
  COLUMN_SETS,
  columnSetOf,
  conditionLabel,
  DEFAULT_COLUMNS,
  DEFAULT_STATE,
  definitionOf,
  deleteScan,
  draftFromParams,
  draftTimeframes,
  draftToParams,
  EMPTY_HISTORY,
  extraTimeframes,
  FAMILIES,
  familyOf,
  FIELD_GROUPS,
  isDirty,
  isEdited,
  matches,
  moveColumn,
  nextSort,
  NUMERIC_FIELDS,
  parseState,
  PRESETS,
  quickLabel,
  quickMatches,
  recordDraft,
  redoDraft,
  renameScan,
  restoreScan,
  revertDraft,
  rowWindow,
  saveActive,
  saveAsNew,
  sameDefinition,
  scrollToReveal,
  searchFields,
  selectScan,
  setColumns,
  toggleColumn,
  TREND_FIELDS,
  undoDraft,
  withField,
  withOp,
  withTimeframe,
  type Condition,
  type Draft,
  type ScreenerState,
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

  it("groups fields as Momentum / Volatility / Liquidity; every field is reachable from exactly one item", () => {
    expect(FIELD_GROUPS.slice(0, 3).map((g) => g.label)).toEqual(["Momentum", "Volatility", "Liquidity"]);
    const items = FIELD_GROUPS.flatMap((g) => g.items.map((it) => it.field));
    expect(new Set(items).size).toBe(items.length);
    // RSI and EMA trend appear once; their other timeframes come from the timeframe slot.
    const reachable = items.flatMap((f) => {
      const fam = familyOf(f);
      return fam ? Object.values(FAMILIES[fam.family].byTf) : [f];
    });
    expect(new Set(reachable).size).toBe(reachable.length);
    expect([...reachable].sort()).toEqual([...Object.keys(NUMERIC_FIELDS), ...Object.keys(TREND_FIELDS)].sort());
  });
});

describe("draft undo / redo", () => {
  const d = (n: number): Draft => ({ conditions: [{ id: String(n), field: "rsi1h", op: "<=", value: n }], sort: { key: "rsi1h", dir: "asc" }, columns: [...DEFAULT_COLUMNS] });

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

describe("timeframes (per-condition slot)", () => {
  it("knows each RSI / trend field's family and timeframe", () => {
    expect(familyOf("rsi15m")).toEqual({ family: "rsi", tf: "15m" });
    expect(familyOf("trend1d")).toEqual({ family: "trend", tf: "1d" });
    expect(familyOf("changePct")).toBeNull();
  });

  it("changing the timeframe keeps the comparison and shows in the chip text", () => {
    const c: Condition = { id: "1", field: "rsi1h", op: "<=", value: 30 };
    const fast = withTimeframe(c, "15m");
    expect(fast).toEqual({ id: "1", field: "rsi15m", op: "<=", value: 30 });
    expect(conditionLabel(fast)).toBe("RSI 15m ≤ 30");
    expect(conditionLabel(withTimeframe({ id: "2", field: "trend4h", op: "is", value: "down" }, "1d"))).toBe("EMA trend 1D is down");
    // Fields without timeframes are left alone.
    const vol: Condition = { id: "3", field: "volatility", op: ">=", value: 2 };
    expect(withTimeframe(vol, "15m")).toBe(vol);
  });

  it("changes the result", () => {
    const rows = [row("AUSDT", { rsi1h: 25, rsi15m: 60 }), row("BUSDT", { rsi1h: 55, rsi15m: 20 }), row("CUSDT", { rsi1h: 20 })];
    const c: Condition = { id: "1", field: "rsi1h", op: "<=", value: 30 };
    const sort = { key: "symbol" as const, dir: "asc" as const };
    expect(applyScreen(rows, { conditions: [c], sort }).map((r) => r.symbol)).toEqual(["AUSDT", "CUSDT"]);
    // CUSDT has no 15m value yet (not loaded): it never matches.
    expect(applyScreen(rows, { conditions: [withTimeframe(c, "15m")], sort }).map((r) => r.symbol)).toEqual(["BUSDT"]);
  });

  it("asks the server only for the extra timeframes in use", () => {
    expect(extraTimeframes(["rsi1h", "trend4h", "price"])).toEqual([]);
    expect(extraTimeframes(["trend1d", "rsi15m", "rsi1d"])).toEqual(["15m", "1d"]);
    const d: Draft = { conditions: [{ id: "1", field: "rsi1d", op: ">=", value: 50 }], sort: { key: "rsi15m", dir: "desc" }, columns: ["price"] };
    expect(draftTimeframes(d)).toEqual(["15m", "1d"]);
    expect(draftTimeframes({ ...d, conditions: [], sort: PRESETS[0].sort, columns: ["price", "trend15m"] })).toEqual(["15m"]);
  });
});

describe("quick picks", () => {
  it("labels values in the field's unit with a sign for changes", () => {
    expect(quickLabel("changePct", { op: ">=", value: 10 })).toBe("≥ +10%");
    expect(quickLabel("changePct", { op: "<=", value: -5 })).toBe("≤ -5%");
    expect(quickLabel("rsi1h", { op: "between", value: 40, value2: 60 })).toBe("between 40 and 60");
    expect(quickLabel("quoteVolume", { op: ">=", value: 50 })).toBe("≥ 50 M USDT");
    expect(quickLabel("volSpike", { op: ">=", value: 2 })).toBe("≥ 2×");
  });

  it("one click sets the operator and value(s)", () => {
    const c: Condition = { id: "1", field: "changePct", op: "between", value: 1, value2: 2 };
    const q = NUMERIC_FIELDS.changePct.quick![0];
    const next = applyQuick(c, q);
    expect(next).toEqual({ id: "1", field: "changePct", op: ">=", value: 10 });
    expect(quickMatches(next, q)).toBe(true);
    expect(quickMatches(c, q)).toBe(false);
    const range = applyQuick({ id: "2", field: "rsi4h", op: ">=", value: 0 }, { op: "between", value: 40, value2: 60 });
    expect(range).toEqual({ id: "2", field: "rsi4h", op: "between", value: 40, value2: 60 });
  });

  it("every numeric field offers some", () => {
    for (const meta of Object.values(NUMERIC_FIELDS)) expect(meta.quick?.length).toBeGreaterThan(0);
  });
});

describe("field picker", () => {
  it("searching 'rsi' shows only RSI", () => {
    const groups = searchFields("rsi");
    expect(groups.flatMap((g) => g.items.map((it) => it.label))).toEqual(["RSI"]);
    expect(groups.map((g) => g.label)).toEqual(["Momentum"]);
  });

  it("matches words in any order, by keyword too, case-insensitively", () => {
    expect(searchFields("VOLUME").flatMap((g) => g.items.map((it) => it.field))).toEqual(["volSpike", "quoteVolume"]);
    expect(searchFields("perpetual").flatMap((g) => g.items.map((it) => it.field))).toEqual(["openInterestUsd", "fundingRate"]);
    expect(searchFields("24h low").flatMap((g) => g.items.map((it) => it.field))).toEqual(["fromLowPct"]);
    expect(searchFields("nothing like this")).toEqual([]);
    expect(searchFields("  ").length).toBe(FIELD_GROUPS.length);
  });

  it("switching field keeps values within a family and starts other metrics at a sensible value", () => {
    const rsi: Condition = { id: "1", field: "rsi4h", op: "between", value: 30, value2: 40 };
    expect(withField(rsi, "rsi1h")).toEqual({ ...rsi, field: "rsi1h" });
    expect(withField(rsi, "changePct")).toEqual({ id: "1", field: "changePct", op: ">=", value: 10 });
    expect(withField(rsi, "trend1h")).toEqual({ id: "1", field: "trend1h", op: "is", value: "up" });
    expect(withField({ id: "1", field: "trend1h", op: "is", value: "down" }, "trend4h")).toEqual({ id: "1", field: "trend4h", op: "is", value: "down" });
    expect(withField({ id: "1", field: "trend1h", op: "is", value: "down" }, "price")).toEqual({ id: "1", field: "price", op: ">=", value: 0 });
  });
});

describe("columns", () => {
  it("names the sets and recognises them by exact order", () => {
    expect(COLUMN_SETS.map((s) => s.label)).toEqual(["Standard", "Momentum", "Volatility"]);
    expect(columnSetOf(setColumns("momentum"))).toBe("momentum");
    expect(columnSetOf([...setColumns("momentum")].reverse())).toBeNull();
    for (const s of COLUMN_SETS) expect(s.columns.every((c) => COLUMN_IDS.includes(c))).toBe(true);
  });

  it("shows a column at its usual place and hides it again", () => {
    const cols = setColumns("volatility"); // spark, price, changePct, volatility, volSpike, fromHighPct, fromLowPct, quoteVolume
    const withRsi = toggleColumn(cols, "rsi1h");
    expect(withRsi.indexOf("rsi1h")).toBe(withRsi.indexOf("volatility") + 1);
    expect(toggleColumn(withRsi, "rsi1h")).toEqual(cols);
    expect(toggleColumn([], "price")).toEqual(["price"]);
    expect(toggleColumn(["price"], "spark")).toEqual(["spark", "price"]);
  });

  it("moves a column and clamps at the ends", () => {
    expect(moveColumn(["a", "b", "c"] as never, "c" as never, -1)).toEqual(["a", "c", "b"]);
    expect(moveColumn(["price", "changePct"], "price", -1)).toEqual(["price", "changePct"]);
    expect(moveColumn(["price", "changePct"], "price", 5)).toEqual(["changePct", "price"]);
  });

  it("every preset sets its columns (and only known ones)", () => {
    for (const p of PRESETS) {
      expect(p.columns.length).toBeGreaterThan(0);
      expect(columnSetOf(p.columns)).not.toBeNull();
    }
    expect(preset("preset:oversold").columns).toEqual(setColumns("momentum"));
    expect(preset("preset:spikes").columns).toEqual(setColumns("volatility"));
  });
});

describe("more presets", () => {
  const rows = [
    row("AUSDT", { changePct: -8, quoteVolume: 5e6, fromLowPct: 0.4, volatility: 7, volSpike: 2.2 }),
    row("BUSDT", { changePct: -2, quoteVolume: 5e6, fromLowPct: 6, volatility: 3, volSpike: 3 }),
    row("CUSDT", { changePct: 4, quoteVolume: 5e6, fromLowPct: 0.9, volatility: 9, volSpike: 1.1 }),
    row("DUSDT", { changePct: -12, quoteVolume: 2e5, fromLowPct: 0.1, volatility: 12, volSpike: 4 }),
  ];
  const run = (id: string) => applyScreen(rows, preset(id)).map((r) => r.symbol);

  it("Top losers: falling pairs with volume, biggest drop first", () => {
    expect(run("preset:losers")).toEqual(["AUSDT", "BUSDT"]);
  });
  it("Near 24h low: within 1% of the low, closest first", () => {
    expect(run("preset:lows")).toEqual(["AUSDT", "CUSDT"]);
  });
  it("Volatility expansion: wide swings with a volume pick-up, most volatile first", () => {
    expect(run("preset:expansion")).toEqual(["AUSDT"]);
  });
  it("uses our own names, unique ids", () => {
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    expect(PRESETS.map((p) => p.name)).toEqual(["All pairs", "Top gainers", "Top losers", "Oversold RSI", "Volume spikes", "Near 24h high", "Near 24h low", "Volatility expansion"]);
  });
});

describe("scan state: stash, save, delete", () => {
  const mine = { id: "m1", name: "Mine", conditions: [{ id: "a", field: "rsi4h", op: "<=", value: 40 } as Condition], sort: { key: "rsi4h" as const, dir: "asc" as const }, columns: setColumns("momentum") };
  const base: ScreenerState = { saved: [mine], activeId: "m1", draft: definitionOf(mine), stash: {} };
  const edit = (s: ScreenerState): ScreenerState => ({ ...s, draft: { ...s.draft, sort: { key: "price", dir: "desc" } } });

  it("switching scans stashes edits and brings them back", () => {
    let s = edit(base);
    expect(isDirty(s)).toBe(true);
    s = selectScan(s, preset("preset:gainers"));
    expect(s.activeId).toBe("preset:gainers");
    expect(s.draft).toEqual(definitionOf(preset("preset:gainers")));
    expect(isEdited(s, "m1")).toBe(true);
    expect(isEdited(s, "preset:gainers")).toBe(false);
    s = selectScan(s, mine);
    expect(s.draft.sort).toEqual({ key: "price", dir: "desc" });
    expect(s.stash).toEqual({});
    // A clean scan leaves no stash entry behind.
    s = selectScan(revertDraft(s), preset("preset:all"));
    expect(s.stash).toEqual({});
    // Choosing the scan that is already open changes nothing.
    expect(selectScan(s, preset("preset:all"))).toBe(s);
  });

  it("save writes the draft into the saved scan; presets are never overwritten", () => {
    const s = saveActive(edit(base));
    expect(s.saved[0].sort).toEqual({ key: "price", dir: "desc" });
    expect(isDirty(s)).toBe(false);
    const onPreset = edit({ ...base, activeId: "preset:all", draft: definitionOf(PRESETS[0]) });
    expect(saveActive(onPreset)).toBe(onPreset);
  });

  it("save as and rename", () => {
    const s = saveAsNew(edit(base), "m2", "Copy");
    expect(s.activeId).toBe("m2");
    expect(s.saved.map((x) => x.name)).toEqual(["Mine", "Copy"]);
    expect(s.saved[0].sort).toEqual(mine.sort);
    expect(renameScan(s, "m2", "Renamed").saved[1].name).toBe("Renamed");
  });

  it("delete is undoable, including the edits and the active scan", () => {
    const edited = edit(base);
    const r = deleteScan(edited, "m1")!;
    expect(r.state.saved).toEqual([]);
    expect(r.state.activeId).toBe("preset:all");
    const back = restoreScan(r.state, r.deleted);
    expect(back.saved).toEqual([mine]);
    expect(back.activeId).toBe("m1");
    expect(back.draft).toEqual(edited.draft);
    // Restoring twice does nothing.
    expect(restoreScan(back, r.deleted)).toBe(back);
    expect(deleteScan(base, "nope")).toBeNull();
  });

  it("delete of an inactive scan keeps its place and stashed edits on undo", () => {
    const other = { ...mine, id: "m0", name: "First" };
    let s: ScreenerState = { ...base, saved: [other, mine] };
    s = selectScan(edit(selectScan(s, other)), mine); // m0 has stashed edits
    const r = deleteScan(s, "m0")!;
    expect(r.state.activeId).toBe("m1");
    expect(r.state.stash).toEqual({});
    const back = restoreScan(r.state, r.deleted);
    expect(back.saved.map((x) => x.id)).toEqual(["m0", "m1"]);
    expect(isEdited(back, "m0")).toBe(true);
  });

  it("stash survives storage, but not for unknown or active scans", () => {
    const parsed = parseState({
      saved: [mine],
      activeId: "m1",
      draft: definitionOf(mine),
      stash: { "preset:gainers": { conditions: [], sort: { key: "price", dir: "asc" } }, ghost: definitionOf(mine), m1: definitionOf(mine) },
    });
    expect(Object.keys(parsed.stash)).toEqual(["preset:gainers"]);
    expect(parsed.stash["preset:gainers"].columns).toEqual([...DEFAULT_COLUMNS]);
  });

  it("scans saved before columns existed get the Standard set; columns round-trip", () => {
    const old = parseState({ saved: [{ id: "o", name: "Old", conditions: [], sort: { key: "price", dir: "asc" } }], activeId: "o" });
    expect(old.saved[0].columns).toEqual([...DEFAULT_COLUMNS]);
    const custom = parseState({ saved: [{ ...mine, columns: ["price", "rsi15m", "bogus", "price"] }], activeId: "m1" });
    expect(custom.saved[0].columns).toEqual(["price", "rsi15m"]);
  });
});

describe("URL form", () => {
  const d: Draft = {
    conditions: [
      { id: "x1", field: "rsi15m", op: "<=", value: 30 },
      { id: "x2", field: "quoteVolume", op: "between", value: 1.5, value2: 20 },
      { id: "x3", field: "trend1d", op: "is", value: "up" },
      { id: "x4", field: "changePct", op: ">=", value: -2.25 },
    ],
    sort: { key: "rsi15m", dir: "asc" },
    columns: setColumns("momentum"),
  };

  it("round-trips through plain, unescaped parameters", () => {
    const p = draftToParams(d);
    expect(p).toEqual({ scan: "rsi15m_le_30*quoteVolume_in_1.5_20*trend1d_is_up*changePct_ge_-2.25", scanSort: "rsi15m_asc", scanCols: "momentum" });
    expect(new URLSearchParams(p).toString()).toBe("scan=rsi15m_le_30*quoteVolume_in_1.5_20*trend1d_is_up*changePct_ge_-2.25&scanSort=rsi15m_asc&scanCols=momentum");
    const back = draftFromParams((k) => p[k] ?? null)!;
    expect(sameDefinition(back, d)).toBe(true);
    expect(back.conditions.map((c) => c.id)).toEqual(["u1", "u2", "u3", "u4"]);
  });

  it("writes custom columns as a list", () => {
    const p = draftToParams({ ...d, columns: ["price", "rsi1d"] });
    expect(p.scanCols).toBe("price*rsi1d");
    expect(draftFromParams((k) => p[k] ?? null)!.columns).toEqual(["price", "rsi1d"]);
  });

  it("drops what it can't read and returns null without parameters", () => {
    expect(draftFromParams(() => null)).toBeNull();
    const back = draftFromParams((k) => ({ scan: "rsi1h_le_x*nope_ge_1*rsi1h_in_1*trend1h_is_sideways*price_ge_2", scanSort: "evil_up", scanCols: "nope*price" })[k] ?? null)!;
    expect(back.conditions).toEqual([{ id: "u5", field: "price", op: ">=", value: 2 }]);
    expect(back.sort).toEqual(PRESETS[0].sort);
    expect(back.columns).toEqual(["price"]);
    expect(draftFromParams((k) => (k === "scan" ? "" : null))).toEqual({ conditions: [], sort: PRESETS[0].sort, columns: [...DEFAULT_COLUMNS] });
  });

  it("compares definitions without condition ids", () => {
    const renamed = { ...d, conditions: d.conditions.map((c, i) => ({ ...c, id: `z${i}` })) };
    expect(sameDefinition(renamed, d)).toBe(true);
    expect(sameDefinition({ ...d, columns: setColumns("standard") }, d)).toBe(false);
  });
});

describe("scrollToReveal", () => {
  it("centres a row that is out of view and leaves a visible one alone", () => {
    // 37px rows, 400px viewport with a 40px head → 360px of body.
    expect(scrollToReveal(2, 0, 400, 37, 40)).toBeNull();
    expect(scrollToReveal(100, 0, 400, 37, 40)).toBe(Math.round(3700 - (360 - 37) / 2));
    expect(scrollToReveal(0, 500, 400, 37, 40)).toBe(0);
    expect(scrollToReveal(-1, 0, 400, 37, 40)).toBeNull();
  });
});
