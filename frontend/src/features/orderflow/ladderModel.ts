/** [price, quantity] */
type Level = readonly [number, number];

export interface LadderRow {
  /** Row price (multiple of the step). */
  price: number;
  /** Resting bid quantity grouped into this row. */
  bid: number;
  ask: number;
  /** Volume traded at this row since the ladder opened (aggressive buys / sells). */
  bought: number;
  sold: number;
}

/** Integer row key; bids round down and asks round up so a row never mixes both sides of the spread. */
export const rowKey = (price: number, step: number, side: "bid" | "ask") =>
  side === "bid" ? Math.floor(price / step + 1e-9) : Math.ceil(price / step - 1e-9);

function group(levels: readonly Level[], step: number, side: "bid" | "ask") {
  const out = new Map<number, number>();
  for (const [p, q] of levels) {
    const k = rowKey(p, step, side);
    out.set(k, (out.get(k) ?? 0) + q);
  }
  return out;
}

/** Traded volume by raw price → by row key. */
export function groupTraded(traded: ReadonlyMap<number, { bought: number; sold: number }>, step: number) {
  const out = new Map<number, { bought: number; sold: number }>();
  for (const [p, v] of traded) {
    const k = rowKey(p, step, "bid");
    const cur = out.get(k);
    if (cur) {
      cur.bought += v.bought;
      cur.sold += v.sold;
    } else out.set(k, { ...v });
  }
  return out;
}

/**
 * A price ladder of `count` rows centred on `center`, highest price first,
 * with the book and traded volume grouped into rows of `step`.
 */
export function buildLadder(
  bids: readonly Level[],
  asks: readonly Level[],
  step: number,
  center: number,
  count: number,
  traded: ReadonlyMap<number, { bought: number; sold: number }>,
): LadderRow[] {
  if (!(step > 0) || !(center > 0) || count <= 0) return [];
  const b = group(bids, step, "bid");
  const a = group(asks, step, "ask");
  const t = groupTraded(traded, step);
  const top = Math.round(center / step) + Math.floor(count / 2);
  const rows: LadderRow[] = [];
  for (let k = top; k > top - count; k--) {
    const tv = t.get(k);
    // Float noise from k * step would show as 0.30000000000000004.
    const price = Number((k * step).toPrecision(12));
    rows.push({ price, bid: b.get(k) ?? 0, ask: a.get(k) ?? 0, bought: tv?.bought ?? 0, sold: tv?.sold ?? 0 });
  }
  return rows;
}

/** Grouping choices for a price: 1, 2, 5, 10, 25, 50, 100 × the smallest displayed unit. */
export function ladderSteps(price: number, decimals: number): number[] {
  const unit = 10 ** -decimals;
  const raw = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000].map((m) => Number((m * unit).toPrecision(6)));
  // Keep steps that give a useful ladder: not wider than ~2% of the price.
  const useful = raw.filter((s) => s <= price * 0.02);
  return useful.length ? useful : raw.slice(0, 1);
}

/** Share of resting bid quantity among bids + asks, 0..1 (0.5 when empty). */
export function bookImbalance(bids: readonly Level[], asks: readonly Level[]): number {
  const sb = bids.reduce((s, [, q]) => s + q, 0);
  const sa = asks.reduce((s, [, q]) => s + q, 0);
  return sb + sa > 0 ? sb / (sb + sa) : 0.5;
}
