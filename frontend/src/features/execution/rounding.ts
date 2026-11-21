/**
 * Client-side mirrors of the exchange filters, so the ticket and dragged chart lines show
 * the values the backend will actually send. The backend re-checks everything exactly.
 */

/** Fraction digits of a step like "0.00100000" (→ 3). */
export function decimalsOf(step: string): number {
  const frac = step.split(".")[1]?.replace(/0+$/, "") ?? "";
  return frac.length;
}

const isOn = (step: string) => Number(step) > 0;

/** Rounds down to a multiple of `step`; a disabled ("0") step only trims to 8 places. */
export function floorToStep(value: number, step: string): string {
  if (!isOn(step)) return trimZeros(value.toFixed(8));
  const s = Number(step);
  const d = decimalsOf(step);
  // The epsilon keeps 0.3 / 0.1 from flooring to 2.
  return (Math.floor(value / s + 1e-9) * s).toFixed(d);
}

/** Rounds to the nearest multiple of `tick`. */
export function roundToTick(value: number, tick: string): string {
  if (!isOn(tick)) return trimZeros(value.toFixed(8));
  const s = Number(tick);
  return (Math.round(value / s) * s).toFixed(decimalsOf(tick));
}

function trimZeros(s: string) {
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

/** A decimal string the API accepts ("1", "0.25"), or null. */
export function asDecimal(input: string): string | null {
  const s = input.trim();
  return /^\d{1,20}(\.\d{1,18})?$/.test(s) && Number(s) > 0 ? s : null;
}
