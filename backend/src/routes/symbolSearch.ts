/** What a symbol search reads of a listing row. */
export interface Searchable {
  symbol: string;
  name?: string;
}

/** Work counters a test can ask for: the most candidates held at once, and how many times two rows were compared. */
export interface SearchStats {
  held: number;
  compares: number;
}

/**
 * The best `limit` rows of `list` for the upper-case query `q`: an exact symbol first, then a symbol
 * prefix, a symbol containing it, a name containing it; within a class the shorter symbol, then
 * `localeCompare` on the symbol, then the listing's own order. The same answer as sorting every match
 * and cutting the first `limit`, but only `limit` candidates are ever kept (a binary insertion into a
 * short sorted array), so a short query that matches thousands of rows no longer pays to sort them all.
 */
export function searchSymbols<T extends Searchable>(list: readonly T[], q: string, limit: number, stats?: SearchStats): T[] {
  interface Held {
    s: T;
    r: number;
  }
  const best: Held[] = [];
  const cmp = (a: Held, b: Held) => {
    if (stats) stats.compares++;
    return a.r - b.r || a.s.symbol.length - b.s.symbol.length || a.s.symbol.localeCompare(b.s.symbol);
  };
  for (const s of list) {
    const r = s.symbol === q ? 0 : s.symbol.startsWith(q) ? 1 : s.symbol.includes(q) ? 2 : s.name?.toUpperCase().includes(q) ? 3 : 4;
    if (r === 4) continue;
    const cand: Held = { s, r };
    // Equal rows keep the listing's order, and this one is later than everything held: it goes after its equals.
    if (best.length >= limit && cmp(cand, best[best.length - 1]) >= 0) continue;
    let lo = 0;
    let hi = best.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cmp(cand, best[mid]) >= 0) lo = mid + 1;
      else hi = mid;
    }
    best.splice(lo, 0, cand);
    if (best.length > limit) best.pop();
    if (stats && best.length > stats.held) stats.held = best.length;
  }
  return best.map((x) => x.s);
}
