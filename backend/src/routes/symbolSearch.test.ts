import { describe, expect, it } from "vitest";
import { searchSymbols, type Searchable } from "./symbolSearch.js";

/**
 * Security SEC2, item 6b: the `q` path of GET /api/symbols kept every match, sorted all of them and
 * cut the first `limit`. It now keeps only the best `limit` as it reads the listing. The order must
 * stay exactly what the full sort gave, ties included (the listing's own order breaks them).
 */

/** The code this replaced, kept here as the reference. */
function fullSort<T extends Searchable>(list: T[], q: string, limit: number): T[] {
  const rank = (s: T) => (s.symbol === q ? 0 : s.symbol.startsWith(q) ? 1 : s.symbol.includes(q) ? 2 : s.name?.toUpperCase().includes(q) ? 3 : 4);
  return list
    .map((s) => ({ s, r: rank(s) }))
    .filter((x) => x.r < 4)
    .sort((a, b) => a.r - b.r || a.s.symbol.length - b.s.symbol.length || a.s.symbol.localeCompare(b.s.symbol))
    .slice(0, limit)
    .map((x) => x.s);
}

/** 12,000 rows with plenty of equal symbols (the same name on NSE and BSE) and equal ranks and lengths. */
const LISTING = Array.from({ length: 12_000 }, (_, i) => ({
  symbol: i % 7 === 0 ? `STOCK${i % 1000}` : i % 5 === 0 ? `ABC${i % 400}` : `ZED${(i * 37) % 9000}`,
  name: i % 11 === 0 ? `Reliance Stock ${i} Limited` : `Company ${i} Industries`,
  id: i,
}));

describe("searchSymbols", () => {
  it("gives exactly the order of the full sort, for every kind of query and limit", () => {
    for (const q of ["STOCK", "STOCK12", "ABC1", "ZED", "Z", "RELIANCE", "COMPANY 77", "NOPE", "1", "STOCK0"]) {
      for (const limit of [1, 5, 50, 500, 20_000]) {
        const got = searchSymbols(LISTING, q, limit);
        const want = fullSort(LISTING, q, limit);
        expect(got.map((r) => r.id), `${q} / ${limit}`).toEqual(want.map((r) => r.id));
      }
    }
  });

  it("keeps duplicates in the listing's order", () => {
    const seen = new Map<string, number>();
    for (const r of LISTING) seen.set(r.symbol, (seen.get(r.symbol) ?? 0) + 1);
    const dup = [...seen].find(([symbol, n]) => symbol.startsWith("STOCK") && n > 1)![0];
    const got = searchSymbols(LISTING, dup, 500).filter((r) => r.symbol === dup);
    expect(got.length).toBeGreaterThan(1);
    const ids = got.map((r) => r.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });

  it("holds at most `limit` candidates while it reads, and compares about log2(limit) times per row", () => {
    const n = LISTING.length;
    const stats = { held: 0, compares: 0 };
    const got = searchSymbols(LISTING, "S", 50, stats); // matches thousands of rows
    expect(got).toHaveLength(50);
    expect(stats.held).toBeLessThanOrEqual(50);
    expect(stats.compares).toBeLessThanOrEqual(n * (Math.log2(50) + 2));
    const full = { held: 0, compares: 0 };
    searchSymbols(LISTING, "S", 500, full);
    expect(full.held).toBeLessThanOrEqual(500);
  });
});
