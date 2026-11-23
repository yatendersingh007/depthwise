import { describe, expect, it } from "vitest";
import {
  arrangeRows,
  binanceRow,
  categoriesFor,
  changeText,
  dhanRow,
  expiryLabel,
  nextSort,
  prioritized,
  regionUnavailable,
  searchRows,
  underlyingOf,
  US_PERP_REGION_BLOCKED,
  windowOf,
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
    expect(dhanRow({ symbol: "DHAN:NIFTY-DEC26-FUT", name: "NIFTY DEC FUT", listing: "NSE", expiry: "2026-12-29" })).toMatchObject({ code: "NIFTY DEC", name: "Exp 29 Dec 2026" });
    expect(dhanRow({ symbol: "DHAN:GOLD-DEC26-FUT", name: "GOLD DEC FUT", listing: "MCX", expiry: "2026-12-04" }).name).toBe("Exp 4 Dec 2026 · MCX");
    expect(expiryLabel("bad")).toBe("bad");
    expect(underlyingOf("DHAN:BAJAJ-AUTO-DEC26-FUT")).toBe("BAJAJ");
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
    expect(changeText(null)).toBe("—");
    expect(changeText(NaN)).toBe("—");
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
