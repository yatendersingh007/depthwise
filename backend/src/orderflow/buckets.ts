/** The smallest "nice" step (1, 2, 2.5 or 5 × 10^k) that is ≥ `x`. */
export function niceStep(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const pow = 10 ** Math.floor(Math.log10(x));
  const m = x / pow;
  const nice = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
  // Round away float noise such as 0.30000000000000004.
  return Number((nice * pow).toPrecision(12));
}

/** Price bucket index for `price` at `step` (bucket i covers [i·step, (i+1)·step)). */
export const bucketOf = (price: number, step: number) => Math.floor(price / step + 1e-9);

/** Rounds to 5 significant digits so JSON stays compact. */
export const sig = (v: number) => (v === 0 ? 0 : Number(v.toPrecision(5)));
