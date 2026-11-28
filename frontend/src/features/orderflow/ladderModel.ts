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

/** Share of the visible rows that should hold a resting order before the ladder counts as populated. */
export const TARGET_FILL = 0.6;
/** An already chosen grouping is kept while at least this share of the rows stays populated (no flicker). */
export const KEEP_FILL = 0.35;

/** Share (0..1) of the `count` rows around `center` that hold bid or ask size at this step. */
export function ladderFill(bids: readonly Level[], asks: readonly Level[], step: number, center: number, count: number): number {
  const rows = buildLadder(bids, asks, step, center, count, new Map());
  return rows.length ? rows.filter((r) => r.bid > 0 || r.ask > 0).length / rows.length : 0;
}

/**
 * The grouping to open the ladder with: the smallest step in `steps` (ascending) that leaves at least
 * TARGET_FILL of the `count` visible rows populated, else the step with the most populated rows. A
 * 20-level book at a 0.01 tick on BTC fills 2 or 3 rows of 25; grouping it makes the ladder read.
 * Pass the step chosen before as `current` to keep it while it stays reasonably populated.
 */
export function pickAutoStep(
  bids: readonly Level[],
  asks: readonly Level[],
  steps: readonly number[],
  center: number,
  count: number,
  current?: number | null,
): number {
  if (!steps.length) return NaN;
  if (current != null && steps.includes(current) && ladderFill(bids, asks, current, center, count) >= KEEP_FILL) return current;
  let best = steps[0];
  let bestFill = -1;
  for (const s of steps) {
    const f = ladderFill(bids, asks, s, center, count);
    if (f >= TARGET_FILL) return s;
    if (f > bestFill + 1e-9) {
      best = s;
      bestFill = f;
    }
  }
  return best;
}

/** Share of resting bid quantity among bids + asks, 0..1 (0.5 when empty). */
export function bookImbalance(bids: readonly Level[], asks: readonly Level[]): number {
  const sb = bids.reduce((s, [, q]) => s + q, 0);
  const sa = asks.reduce((s, [, q]) => s + q, 0);
  return sb + sa > 0 ? sb / (sb + sa) : 0.5;
}
