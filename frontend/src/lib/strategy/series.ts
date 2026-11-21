import { atr, bollinger, ema, macd, rsi, sma, stochRsi, vwap, type Series } from "../indicators";
import type { Candle } from "../types";
import { INDICATORS, outputOf, type IndicatorId, type Operand, type PriceSource } from "./spec";

export function priceSeries(candles: readonly Candle[], source: PriceSource): number[] {
  switch (source) {
    case "hl2":
      return candles.map((c) => (c.high + c.low) / 2);
    case "hlc3":
      return candles.map((c) => (c.high + c.low + c.close) / 3);
    case "ohlc4":
      return candles.map((c) => (c.open + c.high + c.low + c.close) / 4);
    default:
      return candles.map((c) => c[source]);
  }
}

function rolling(values: number[], n: number, pick: (a: number, b: number) => number): Series {
  const out: Series = new Array(values.length).fill(null);
  for (let i = n - 1; i < values.length; i++) {
    let m = values[i];
    for (let j = i - n + 1; j < i; j++) m = pick(m, values[j]);
    out[i] = m;
  }
  return out;
}

/** Every output of one indicator over the whole history (index i only depends on bars <= i). */
export function indicatorOutputs(id: IndicatorId, candles: readonly Candle[], params: Record<string, number>, source: PriceSource = "close"): Record<string, Series> {
  const src = () => priceSeries(candles, source);
  const p = (key: string) => params[key] ?? INDICATORS[id].params.find((d) => d.key === key)?.default ?? 1;
  switch (id) {
    case "sma":
      return { value: sma(src(), p("period")) };
    case "ema":
      return { value: ema(src(), p("period")) };
    case "rsi":
      return { value: rsi(src(), p("period")) };
    case "macd":
      return { ...macd(src(), p("fast"), p("slow"), p("signal")) };
    case "bb":
      return { ...bollinger(src(), p("period"), p("mult")) };
    case "atr":
      return { value: atr(candles as Candle[], p("period")) };
    case "stochRsi":
      return { ...stochRsi(src(), p("rsiPeriod"), p("stochPeriod"), p("k"), p("d")) };
    case "vwap":
      return { value: vwap(candles as Candle[]) };
    case "highest":
      return { value: rolling(src(), p("period"), Math.max) };
    case "lowest":
      return { value: rolling(src(), p("period"), Math.min) };
    case "roc": {
      const v = src();
      const n = p("period");
      return { value: v.map((x, i) => (i >= n && v[i - n] !== 0 ? (x / v[i - n] - 1) * 100 : null)) };
    }
  }
}

const shift = (s: Series, n: number): Series => (n ? s.map((_, i) => (i >= n ? s[i - n] : null)) : s);

/** Computes operand series for one candle array, sharing work between identical indicators. */
export class SeriesCache {
  private outputs = new Map<string, Record<string, Series>>();
  private operands = new Map<string, Series | number>();

  constructor(readonly candles: readonly Candle[]) {}

  /** A series, or a number for constants. */
  operand(o: Operand): Series | number {
    if (o.type === "const") return o.value;
    const key = JSON.stringify(o);
    let s = this.operands.get(key);
    if (s === undefined) {
      if (o.type === "price") s = shift(priceSeries(this.candles, o.source), o.offset ?? 0);
      else s = shift(this.indicator(o.indicator, o.params, o.source)[outputOf(o)] ?? [], o.offset ?? 0);
      this.operands.set(key, s);
    }
    return s;
  }

  indicator(id: IndicatorId, params: Record<string, number>, source: PriceSource = "close"): Record<string, Series> {
    const key = `${id}|${source}|${JSON.stringify(params)}`;
    let out = this.outputs.get(key);
    if (!out) {
      out = indicatorOutputs(id, this.candles, params, source);
      this.outputs.set(key, out);
    }
    return out;
  }
}
