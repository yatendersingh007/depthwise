/**
 * Exact decimal arithmetic for exchange filters: values are bigints scaled by 10^18, so
 * tick/step rounding never suffers from binary floating point (0.1 + 0.2 and friends).
 */
export const SCALE = 18;
const ONE = 10n ** BigInt(SCALE);
const DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;

export const isDecimal = (s: string) => DECIMAL_RE.test(s);

/** Parses a non-negative decimal string ("0.00100000"); digits beyond 18 places are truncated. */
export function parseDec(s: string): bigint {
  const m = DECIMAL_RE.exec(s.trim());
  if (!m) throw new Error(`Not a decimal: ${s}`);
  const frac = (m[2] ?? "").slice(0, SCALE).padEnd(SCALE, "0");
  return BigInt(m[1]) * ONE + BigInt(frac);
}

/** Plain decimal string without trailing zeros ("0.001", "42"). */
export function formatDec(v: bigint): string {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const int = abs / ONE;
  const frac = (abs % ONE).toString().padStart(SCALE, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

export type Rounding = "floor" | "ceil" | "nearest";

/** Rounds to a multiple of `step`; a zero step (filter disabled) leaves the value as is. */
export function roundToStep(v: bigint, step: bigint, mode: Rounding): bigint {
  if (step <= 0n) return v;
  const rem = v % step;
  if (rem === 0n) return v;
  const down = v - rem;
  if (mode === "floor") return down;
  if (mode === "ceil") return down + step;
  return rem * 2n >= step ? down + step : down;
}

export const mulDec = (a: bigint, b: bigint) => (a * b) / ONE;
