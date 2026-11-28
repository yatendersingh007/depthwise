import { describe, expect, it } from "vitest";
import {
  arrangeRows,
  binanceRow,
  categoriesFor,
  categoryPatch,
  changeDir,
  changeText,
  dhanRow,
  emptyListMessage,
  expiryLabel,
  expiryMonth,
  indianListing,
  loadingText,
  nextSort,
  prioritized,
  regionUnavailable,
  rowLabel,
  searchRows,
  snapshotProgress,
  SNAPSHOT_PENDING_TOLERANCE,
  underlyingOf,
  US_PERP_REGION_BLOCKED,
  windowOf,
  withQuote,
  type ListRow,
  type RowQuote,
} from "./marketLists";

const row = (symbol: string, code = symbol, name = ""): ListRow => ({ symbol, code, name, quote: "" });

describe("market categories", () => {
  it("offers the Indian tabs only when the server serves Dhan", () => {
    expect(categoriesFor(false).map((c) => c.id)).toEqual(["watchlist", "crypto", "us", "commodities"]);
    expect(categoriesFor(true).map((c) => c.id)).toEqual(["watchlist", "crypto", "indices", "india", "us", "commodities", "futures"]);
  });
});

describe("list rows", () => {
  it("names Binance pairs and perpetuals by base asset", () => {
    expect(binanceRow({ symbol: "BINANCE:NVDAUSDT.P", baseAsset: "NVDA", quoteAsset: "USDT", name: "NVIDIA perpetual" })).toEqual({
      symbol: "BINANCE:NVDAUSDT.P",
      code: "NVDA",
      name: "NVIDIA perpetual",
      quote: "USDT",
    });
    expect(binanceRow({ symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT" }).name).toBe("");
  });

  it("shows Indian equities by symbol and name, BSE ones without the suffix", () => {
    expect(dhanRow({ symbol: "DHAN:RELIANCE", name: "Reliance Industries", listing: "NSE" })).toEqual({ symbol: "DHAN:RELIANCE", code: "RELIANCE", name: "Reliance Industries", quote: "" });
    expect(dhanRow({ symbol: "DHAN:RELIANCE.BSE", name: "Reliance Industries", listing: "BSE" }).code).toBe("RELIANCE");
    // A name that only repeats the symbol is dropped.
    expect(dhanRow({ symbol: "DHAN:ITC", name: "ITC" }).name).toBe("");
  });

  it("shows futures like a broker does, with the expiry underneath", () => {
    expect(dhanRow({ symbol: "DHAN:NIFTY-DEC26-FUT", name: "NIFTY DEC FUT", listing: "NSE", expiry: "2026-12-29" })).toMatchObject({ code: "NIFTY", suffix: "DEC26", name: "Exp 29 Dec 2026" });
    expect(dhanRow({ symbol: "DHAN:GOLD-DEC26-FUT", name: "GOLD DEC FUT", listing: "MCX", expiry: "2026-12-04" }).name).toBe("Exp 4 Dec 2026 · MCX");
    expect(expiryLabel("bad")).toBe("bad");
    expect(underlyingOf("DHAN:BAJAJ-AUTO-DEC26-FUT")).toBe("BAJAJ");
  });
});

describe("futures rows keep their contract month visible", () => {
  it("splits the underlying from the month: the month is a separate, never-shrinking part", () => {
    const bank = dhanRow({ symbol: "DHAN:BANKNIFTY-DEC26-FUT", name: "BANKNIFTY DEC FUT", listing: "NSE", expiry: "2026-12-29" });
    expect(bank).toEqual({ symbol: "DHAN:BANKNIFTY-DEC26-FUT", code: "BANKNIFTY", suffix: "DEC26", name: "Exp 29 Dec 2026", quote: "" });
    expect(rowLabel(bank)).toBe("BANKNIFTY DEC26");
    // The same underlying a year on is a different contract, and says so.
    expect(dhanRow({ symbol: "DHAN:MIDCPNIFTY-JAN27-FUT", name: "MIDCPNIFTY JAN FUT", listing: "NSE", expiry: "2027-01-26" })).toMatchObject({ code: "MIDCPNIFTY", suffix: "JAN27" });
    // Commodities and BSE keep the listing on the second line.
    expect(dhanRow({ symbol: "DHAN:CRUDEOIL-DEC26-FUT", name: "CRUDEOIL DEC FUT", listing: "MCX", expiry: "2026-12-18" })).toMatchObject({ code: "CRUDEOIL", suffix: "DEC26", name: "Exp 18 Dec 2026 · MCX" });
  });

  it("drops only the month word that is the expiry's own, and keeps a name that has none", () => {
    expect(dhanRow({ symbol: "DHAN:X-DEC26-FUT", name: "TATA MOTORS DEC FUT", expiry: "2026-12-29" })).toMatchObject({ code: "TATA MOTORS", suffix: "DEC26" });
    // A name ending in a different three-letter word is not touched.
    expect(dhanRow({ symbol: "DHAN:X-DEC26-FUT", name: "SOMETHING ABC FUT", expiry: "2026-12-29" })).toMatchObject({ code: "SOMETHING ABC", suffix: "DEC26" });
    expect(dhanRow({ symbol: "DHAN:X-DEC26-FUT", name: "NIFTY JAN FUT", expiry: "2026-12-29" })).toMatchObject({ code: "NIFTY JAN", suffix: "DEC26" });
    // An unreadable expiry leaves the row as it was.
    expect(dhanRow({ symbol: "DHAN:X-FUT", name: "NIFTY DEC FUT", expiry: "soon" })).toMatchObject({ code: "NIFTY DEC", name: "Exp soon" });
    expect(dhanRow({ symbol: "DHAN:X-FUT", name: "NIFTY DEC FUT", expiry: "soon" }).suffix).toBeUndefined();
    expect(expiryMonth("2027-02-23")).toBe("FEB27");
    expect(expiryMonth("2027-13-01")).toBeNull();
    expect(rowLabel({ code: "RELIANCE" })).toBe("RELIANCE");
  });

  it("finds a future by its month as well as its underlying", () => {
    const rows = [
      dhanRow({ symbol: "DHAN:BANKNIFTY-DEC26-FUT", name: "BANKNIFTY DEC FUT", expiry: "2026-12-29" }),
      dhanRow({ symbol: "DHAN:BANKNIFTY-JAN27-FUT", name: "BANKNIFTY JAN FUT", expiry: "2027-01-26" }),
      dhanRow({ symbol: "DHAN:NIFTY-DEC26-FUT", name: "NIFTY DEC FUT", expiry: "2026-12-29" }),
    ];
    expect(searchRows(rows, "banknifty").map((r) => r.suffix)).toEqual(["DEC26", "JAN27"]);
    expect(searchRows(rows, "BANKNIFTY JAN").map((r) => r.symbol)).toEqual(["DHAN:BANKNIFTY-JAN27-FUT"]);
    expect(searchRows(rows, "dec26").map((r) => r.code)).toEqual(["BANKNIFTY", "NIFTY"]);
  });
});

describe("the listing behind a category", () => {
  it("gives the same filters the list is loaded with, and none for non-Indian categories", () => {
    expect(indianListing("india", "NSE")).toEqual({ assetClass: "stock,etf", listing: "NSE", contract: "none" });
    expect(indianListing("india", "BSE")).toEqual({ assetClass: "stock,etf", listing: "BSE", contract: "none" });
    expect(indianListing("futures", "NSE")).toEqual({ assetClass: "index,stock", listing: "NSE", contract: "future" });
    expect(indianListing("indices", "")).toEqual({ assetClass: "index", contract: "none" });
    expect(indianListing("commodities", "")).toEqual({ listing: "MCX", contract: "future" });
    for (const c of ["watchlist", "crypto", "us"] as const) expect(indianListing(c, "")).toBeNull();
  });
});

describe("snapshot progress and what an empty list says", () => {
  it("counts how many rows have their change: complete when the last few at most are missing", () => {
    expect(snapshotProgress(null)).toBeNull();
    expect(snapshotProgress({ total: 2958, pending: 2958 })).toEqual({ ready: 0, total: 2958, complete: false });
    expect(snapshotProgress({ total: 2958, pending: 1754 })).toEqual({ ready: 1204, total: 2958, complete: false });
    expect(snapshotProgress({ total: 2958, pending: 29 })).toMatchObject({ ready: 2929, complete: true }); // under 1%
    expect(snapshotProgress({ total: 2958, pending: 30 })).toMatchObject({ complete: false });
    expect(snapshotProgress({ total: 0, pending: 0 })).toEqual({ ready: 0, total: 0, complete: true });
    expect(SNAPSHOT_PENDING_TOLERANCE).toBe(0.01);
    expect(loadingText({ ready: 1204, total: 2958, complete: false })).toBe("Loading changes 1,204 / 2,958");
  });

  it("names the cause: the search, changes still loading, or a chip with nothing to show", () => {
    const loading = { ready: 1204, total: 2958, complete: false };
    const done = { ready: 2958, total: 2958, complete: true };
    expect(emptyListMessage({ query: "zzz", matched: 0, chip: "all", progress: null })).toBe("No markets match “zzz”");
    // The search wins even with a chip on: nothing matched, whatever the changes.
    expect(emptyListMessage({ query: " zzz ", matched: 0, chip: "gainers", progress: loading })).toBe("No markets match “zzz”");
    // A chip with changes still loading is not "no gainers".
    expect(emptyListMessage({ query: "", matched: 400, chip: "gainers", progress: loading })).toBe("Gainers appear once changes have loaded (1,204 of 2,958)");
    expect(emptyListMessage({ query: "", matched: 400, chip: "losers", progress: loading })).toMatch(/^Losers appear once changes have loaded/);
    // Complete, and still nothing: that is the answer.
    expect(emptyListMessage({ query: "", matched: 400, chip: "gainers", progress: done })).toBe("No rising markets right now");
    expect(emptyListMessage({ query: "", matched: 400, chip: "losers", progress: null })).toBe("No falling markets right now");
    expect(emptyListMessage({ query: "ab", matched: 3, chip: "gainers", progress: done })).toBe("No rising markets match “ab”");
    expect(emptyListMessage({ query: "", matched: 0, chip: "all", progress: null })).toBe("Nothing listed here");
  });
});

describe("default order", () => {
  it("puts the priority list first in its order, then A to Z, keeping expiries together", () => {
    const rows = [row("DHAN:ZEEL", "ZEEL"), row("DHAN:ABB", "ABB"), row("DHAN:RELIANCE", "RELIANCE"), row("DHAN:HDFCBANK", "HDFCBANK")];
    expect(prioritized(rows, ["HDFCBANK", "RELIANCE"]).map((r) => r.code)).toEqual(["HDFCBANK", "RELIANCE", "ABB", "ZEEL"]);
    const fut = [row("DHAN:TCS-DEC26-FUT"), row("DHAN:NIFTY-DEC26-FUT"), row("DHAN:NIFTY-JAN27-FUT"), row("DHAN:ABB-DEC26-FUT")];
    expect(prioritized(fut, ["NIFTY"], (r) => underlyingOf(r.symbol), (a, b) => underlyingOf(a.symbol).localeCompare(underlyingOf(b.symbol))).map((r) => r.symbol)).toEqual([
      "DHAN:NIFTY-DEC26-FUT",
      "DHAN:NIFTY-JAN27-FUT",
      "DHAN:ABB-DEC26-FUT",
      "DHAN:TCS-DEC26-FUT",
    ]);
  });
});

describe("search", () => {
  const rows = [row("BTCUSDT", "BTC"), row("DHAN:RELIANCE", "RELIANCE", "Reliance Industries"), row("DHAN:TATASTEEL", "TATASTEEL", "Tata Steel"), row("DHAN:TCS", "TCS", "Tata Consultancy Services")];
  it("matches code prefixes first, then names and ids", () => {
    expect(searchRows(rows, "tata").map((r) => r.code)).toEqual(["TATASTEEL", "TCS"]);
    expect(searchRows(rows, " rel ").map((r) => r.code)).toEqual(["RELIANCE"]);
    expect(searchRows([{ ...rows[0], quote: "USDT" }], "btc/usdt")).toHaveLength(1);
    expect(searchRows(rows, "")).toBe(rows);
  });
});

describe("chips and sorting", () => {
  const rows = [row("A"), row("B"), row("C"), row("D")];
  const q = (price: number, changePct: number | null, volume = 0): RowQuote => ({ price, changePct, volume });
  const quotes = new Map([
    ["A", q(10, 2, 5)],
    ["B", q(30, -1, 50)],
    ["C", q(20, null, 1)],
  ]);
  const codes = (list: readonly ListRow[]) => list.map((r) => r.code);

  it("cycles header sorts", () => {
    expect(nextSort(null, "name")).toEqual({ key: "name", dir: "asc" });
    expect(nextSort({ key: "name", dir: "asc" }, "name")).toEqual({ key: "name", dir: "desc" });
    expect(nextSort({ key: "name", dir: "desc" }, "name")).toBeNull();
    expect(nextSort({ key: "name", dir: "asc" }, "price")).toEqual({ key: "price", dir: "desc" });
    expect(nextSort({ key: "change", dir: "desc" }, "change")).toEqual({ key: "change", dir: "asc" });
  });

  it("sorts by price or change with unknown values last either way", () => {
    expect(codes(arrangeRows(rows, quotes, "all", { key: "price", dir: "desc" }))).toEqual(["B", "C", "A", "D"]);
    expect(codes(arrangeRows(rows, quotes, "all", { key: "price", dir: "asc" }))).toEqual(["A", "C", "B", "D"]);
    expect(codes(arrangeRows(rows, quotes, "all", { key: "change", dir: "asc" }))).toEqual(["B", "A", "C", "D"]);
    expect(codes(arrangeRows(rows, quotes, "all", { key: "name", dir: "desc" }))).toEqual(["D", "C", "B", "A"]);
  });

  it("keeps the default order, or orders by volume where asked", () => {
    expect(arrangeRows(rows, quotes, "all", null)).toBe(rows);
    expect(codes(arrangeRows(rows, quotes, "all", null, true))).toEqual(["B", "A", "C", "D"]);
  });

  it("filters gainers and losers, leaving out rows without a known change", () => {
    expect(codes(arrangeRows(rows, quotes, "gainers", null))).toEqual(["A"]);
    expect(codes(arrangeRows(rows, quotes, "losers", null))).toEqual(["B"]);
  });

  it("formats changes, with a dash when unknown", () => {
    expect(changeText(1.234)).toBe("+1.23%");
    expect(changeText(-0.4)).toBe("-0.40%");
    expect(changeText(null)).toBe("--");
    expect(changeText(NaN)).toBe("--");
  });
});

describe("windowing", () => {
  it("renders only the rows in view plus overscan", () => {
    expect(windowOf(3000, 40, 0, 400, 8)).toEqual({ start: 0, end: 19 });
    expect(windowOf(3000, 40, 4000, 400, 8)).toEqual({ start: 92, end: 119 });
    // The list shrank (a search) while scrolled far down: still a valid slice ending at its last row.
    expect(windowOf(10, 40, 4000, 400, 8)).toEqual({ start: 1, end: 10 });
    expect(windowOf(0, 40, 0, 400)).toEqual({ start: 0, end: 0 });
  });
});

describe("region blocks", () => {
  it("names the US stocks tab when the venue refuses this server's region", () => {
    expect(regionUnavailable("us", 451)).toBe(US_PERP_REGION_BLOCKED);
    expect(regionUnavailable("us", 403)).toBe(US_PERP_REGION_BLOCKED);
  });

  it("keeps the plain failure line for other lists, other statuses and no status", () => {
    expect(regionUnavailable("crypto", 451)).toBeNull();
    expect(regionUnavailable("commodities", 403)).toBeNull();
    expect(regionUnavailable("us", 500)).toBeNull();
    expect(regionUnavailable("us", null)).toBeNull();
    expect(regionUnavailable("us", undefined)).toBeNull();
  });
});

describe("an order that does not jump", () => {
  const rows = ["A", "B", "C", "D", "E"].map((c) => row(`DHAN:${c}`, c));
  const q = (price: number, changePct: number | null): RowQuote => ({ price, changePct, volume: 0 });
  const codes = (list: readonly ListRow[]) => list.map((r) => r.code);

  it("sorts from a complete set the same way however the quotes arrived", () => {
    const full = new Map([
      ["DHAN:A", q(1, 2.5)],
      ["DHAN:B", q(1, -1)],
      ["DHAN:C", q(1, 7)],
      ["DHAN:D", q(1, 0)],
      ["DHAN:E", q(1, 3)],
    ]);
    const byChange = { key: "change", dir: "desc" } as const;
    expect(codes(arrangeRows(rows, full, "all", byChange))).toEqual(["C", "E", "A", "D", "B"]);
    // The same quotes inserted in another order: the same list.
    const shuffled = new Map([...full].reverse());
    expect(codes(arrangeRows(rows, shuffled, "all", byChange))).toEqual(codes(arrangeRows(rows, full, "all", byChange)));
    expect(codes(arrangeRows(rows, full, "gainers", null))).toEqual(["C", "E", "A"]);
    expect(codes(arrangeRows(rows, full, "losers", null))).toEqual(["B"]);
  });

  it("a row whose change is null (unknown) goes last in either direction and is no gainer or loser", () => {
    const quotes = new Map([
      ["DHAN:A", q(1, 1)],
      ["DHAN:B", q(1, null)],
      ["DHAN:C", q(1, -2)],
    ]);
    expect(codes(arrangeRows(rows.slice(0, 3), quotes, "all", { key: "change", dir: "desc" }))).toEqual(["A", "C", "B"]);
    expect(codes(arrangeRows(rows.slice(0, 3), quotes, "all", { key: "change", dir: "asc" }))).toEqual(["C", "A", "B"]);
    expect(codes(arrangeRows(rows.slice(0, 3), quotes, "gainers", null))).toEqual(["A"]);
    expect(codes(arrangeRows(rows.slice(0, 3), quotes, "losers", null))).toEqual(["C"]);
    // A genuine 0% is a number: it sorts among the others, ahead of the unknown.
    const flat = new Map([...quotes, ["DHAN:B", q(1, 0)] as const]);
    expect(codes(arrangeRows(rows.slice(0, 3), flat, "all", { key: "change", dir: "desc" }))).toEqual(["A", "B", "C"]);
    expect(changeText(null)).toBe("--");
    expect(changeText(0)).toBe("+0.00%");
  });
});

describe("a change that is not known is a dash, never a coloured 0%", () => {
  it("has no up or down colour, and reads as a dash, for null and for anything that is not a number", () => {
    for (const unknown of [null, undefined, NaN, Infinity, -Infinity]) {
      expect(changeDir(unknown)).toBe("");
      expect(changeText(unknown)).toBe("--");
    }
    expect(changeDir(0)).toBe("up"); // a real 0% (a known previous close, an unchanged price) keeps its colour
    expect(changeDir(1.5)).toBe("up");
    expect(changeDir(-0.01)).toBe("down");
    expect(changeText(0)).toBe("+0.00%");
  });
});

describe("switching category", () => {
  it("returns the Gainers / Losers chip to All and leaves the sort and variants alone", () => {
    expect(categoryPatch("india")).toEqual({ cat: "india", chip: "all" });
    expect(categoryPatch("futures")).toEqual({ cat: "futures", chip: "all" });
    const before = { cat: "india" as const, chip: "gainers" as const, sort: { key: "change", dir: "desc" } as const, variants: { india: "BSE" } };
    const after = { ...before, ...categoryPatch("indices") };
    expect(after).toMatchObject({ cat: "indices", chip: "all", sort: { key: "change", dir: "desc" }, variants: { india: "BSE" } });
  });
});


describe("withQuote", () => {
  it("marks MCX rows with their quote asset without touching the other fields", () => {
    const base = dhanRow({ symbol: "DHAN:GOLD-DEC26-FUT", name: "GOLD DEC FUT", listing: "MCX", expiry: "2026-12-04" });
    const [marked] = withQuote([base], "INR");
    expect(marked.quote).toBe("INR");
    expect(marked.suffix).toBe(base.suffix);
    expect(marked.name).toBe(base.name);
    expect(marked.code).toBe(base.code);
    // dhanRow itself still leaves the quote empty (NSE, index and future rows rely on it).
    expect(base.quote).toBe("");
  });
});
