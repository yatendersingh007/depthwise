import { combine, ema, nulls, onDefined, wma, type Series } from "./core";

/** Hull MA: WMA(2·WMA(n/2) − WMA(n), √n). */
export function hma(values: number[], period: number): Series {
  const half = wma(values, Math.max(1, Math.floor(period / 2)));
  const full = wma(values, period);
  const raw = combine(half, full, (h, f) => 2 * h - f);
  return onDefined(raw, (v) => wma(v, Math.max(1, Math.round(Math.sqrt(period)))));
}

/** Double EMA: 2·EMA − EMA(EMA). */
export function dema(values: number[], period: number): Series {
  const e1 = ema(values, period);
  const e2 = onDefined(e1, (v) => ema(v, period));
  return combine(e1, e2, (a, b) => 2 * a - b);
}

/** Triple EMA: 3·EMA − 3·EMA(EMA) + EMA(EMA(EMA)). */
export function tema(values: number[], period: number): Series {
  const e1 = ema(values, period);
  const e2 = onDefined(e1, (v) => ema(v, period));
  const e3 = onDefined(e2, (v) => ema(v, period));
  return e1.map((a, i) => (a == null || e2[i] == null || e3[i] == null ? null : 3 * a - 3 * (e2[i] as number) + (e3[i] as number)));
}

/** Volume-weighted MA: Σ(price·volume) / Σvolume over `period` bars. */
export function vwma(values: number[], volumes: number[], period: number): Series {
  const out = nulls(values.length);
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < values.length; i++) {
    pv += values[i] * volumes[i];
    vol += volumes[i];
    if (i >= period) {
      pv -= values[i - period] * volumes[i - period];
      vol -= volumes[i - period];
    }
    if (i >= period - 1) out[i] = vol > 0 ? pv / vol : values[i];
  }
  return out;
}
