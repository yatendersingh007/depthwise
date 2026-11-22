import type { Series } from "../indicators";
import type { AssetData, EntryOrder, Order, PositionView, Strategy, TakeLevel } from "./engine";
import { SeriesCache, priceSeries } from "./series";
import { PRICE_SOURCES, type IndicatorId, type PriceSource, type Sizing } from "./spec";

/**
 * Script strategies: a user-written `onBar(ctx, ta)` function. The code runs
 * inside a locked-down Web Worker (strategy.worker.ts) with a time limit; this
 * module only builds the API it sees. `ta.*` reads precomputed indicator
 * series at the current bar (or `offset` bars back), never ahead.
 */

export interface ScriptSource {
  code: string;
  params: Record<string, number>;
}

export interface OrderOptions {
  /** Default 100 (% of equity). */
  size?: number;
  sizeType?: Sizing["type"];
  stopPct?: number;
  stopPrice?: number;
  /** Stop at this many ATR(14) from the fill. */
  stopAtr?: number;
  takePct?: number;
  takePrice?: number;
  /** Take profit at this multiple of the stop distance. */
  takeRR?: number;
  trailPct?: number;
  /** Short note for the trade log ("why I bought"), up to 140 characters. */
  reason?: string;
}

const MAX_REASON = 140;
/** A script-supplied reason, trimmed and capped, or the fallback. */
const scriptReason = (v: unknown, fallback: string) => {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "string") throw new Error("reason must be a string.");
  const s = v.trim().slice(0, MAX_REASON);
  return s ? `Script: ${s}` : fallback;
};

export type ScriptOnBar = (ctx: unknown, ta: unknown) => void;
export type FunctionConstructorLike = new (...args: string[]) => (...args: unknown[]) => unknown;

/** The help text shown next to the editor. Keep in sync with `scriptStrategy`. */
export const SCRIPT_API = `onBar(ctx, ta) runs on every closed bar.
ctx.bar          { time, open, high, low, close, volume }
ctx.index        bar index; ctx.symbol
ctx.price(src = "close", offset = 0)
ctx.position     null | { side, qty, entryPrice, bars, entries, unrealized,
                         stop, take, liquidation }
ctx.equity, ctx.cash, ctx.params.<name>, ctx.state (kept between bars)
ctx.buy(opts?)   go long (reverses a short; adds to a long when pyramiding allows)
ctx.sell(opts?)  go short (reverses a long; adds to a short when pyramiding allows)
ctx.close(reason?) flatten
  opts: { size, sizeType: "percentEquity" | "fixed" | "riskPercent",
          stopPct, stopPrice, stopAtr, takePct, takePrice, takeRR, trailPct,
          reason }   reason = short note shown in the trade log
ctx.log(...values)
ta.sma|ema|rsi|highest|lowest|roc(length, src = "close", offset = 0)
ta.atr(length, offset = 0)   ta.vwap(offset = 0)
ta.macd(fast, slow, signal, src, offset) -> { macd, signal, histogram }
ta.bb(length, mult, src, offset)         -> { upper, middle, lower }
ta.stochRsi(rsiLen, stochLen, k, d, src, offset) -> { k, d }
ta.crossover(a, aPrev, b, bPrev)   ta.crossunder(a, aPrev, b, bPrev)
Values are null until there is enough history.`;

/** Compiles user code to its onBar function (throws SyntaxError with a readable message). */
export function compileScript(code: string, Fn: FunctionConstructorLike): ScriptOnBar {
  const factory = new Fn(`"use strict";\n${code}\n;return typeof onBar === "function" ? onBar : undefined;`);
  const onBar = factory();
  if (typeof onBar !== "function") throw new Error("The script must define a function onBar(ctx, ta).");
  return onBar as ScriptOnBar;
}

const MAX_LOGS = 200;

export function scriptStrategy(onBar: ScriptOnBar, script: ScriptSource, assets: AssetData[], logs: string[]): Strategy {
  const caches = assets.map((a) => new SeriesCache(a.candles));
  const states = assets.map(() => ({}) as Record<string, unknown>);
  const params = Object.freeze({ ...script.params });
  const priceCache = assets.map(() => new Map<PriceSource, number[]>());

  return {
    onBar({ asset, index, candles, position, equity, cash, symbol }) {
      const cache = caches[asset];
      let order: Order | null = null;

      const src = (s: unknown): PriceSource => {
        if (s === undefined) return "close";
        if (typeof s === "string" && (PRICE_SOURCES as readonly string[]).includes(s)) return s as PriceSource;
        throw new Error(`Unknown source ${JSON.stringify(s)}; use one of ${PRICE_SOURCES.join(", ")}.`);
      };
      const idx = (offset: unknown) => {
        const o = offset === undefined ? 0 : Number(offset);
        if (!Number.isInteger(o) || o < 0) throw new Error("offset must be a whole number >= 0 (bars ago; the future is not available).");
        return index - o;
      };
      const len = (n: unknown, name = "length") => {
        const v = Number(n);
        if (!Number.isInteger(v) || v < 1 || v > 5000) throw new Error(`${name} must be a whole number between 1 and 5000.`);
        return v;
      };
      const read = (s: Series | undefined, i: number) => (s && i >= 0 ? (s[i] ?? null) : null);
      const single = (id: IndicatorId, p: Record<string, number>, source: PriceSource, offset: unknown) => read(cache.indicator(id, p, source).value, idx(offset));
      const multi = (id: IndicatorId, p: Record<string, number>, source: PriceSource, offset: unknown) => {
        const out = cache.indicator(id, p, source);
        const i = idx(offset);
        return Object.fromEntries(Object.entries(out).map(([k, s]) => [k, read(s, i)]));
      };
      const cross = (a: unknown, ap: unknown, b: unknown, bp: unknown, up: boolean) =>
        [a, ap, b, bp].every((v) => typeof v === "number" && Number.isFinite(v)) &&
        (up ? (ap as number) <= (bp as number) && (a as number) > (b as number) : (ap as number) >= (bp as number) && (a as number) < (b as number));

      const ta = {
        sma: (n: unknown, s?: unknown, o?: unknown) => single("sma", { period: len(n) }, src(s), o),
        ema: (n: unknown, s?: unknown, o?: unknown) => single("ema", { period: len(n) }, src(s), o),
        rsi: (n: unknown, s?: unknown, o?: unknown) => single("rsi", { period: len(n) }, src(s), o),
        highest: (n: unknown, s?: unknown, o?: unknown) => single("highest", { period: len(n) }, src(s), o),
        lowest: (n: unknown, s?: unknown, o?: unknown) => single("lowest", { period: len(n) }, src(s), o),
        roc: (n: unknown, s?: unknown, o?: unknown) => single("roc", { period: len(n) }, src(s), o),
        atr: (n: unknown, o?: unknown) => single("atr", { period: len(n) }, "close", o),
        vwap: (o?: unknown) => single("vwap", {}, "close", o),
        macd: (f: unknown, sl: unknown, sg: unknown, s?: unknown, o?: unknown) =>
          multi("macd", { fast: len(f, "fast"), slow: len(sl, "slow"), signal: len(sg, "signal") }, src(s), o),
        bb: (n: unknown, m: unknown, s?: unknown, o?: unknown) => {
          const mult = Number(m);
          if (!(mult > 0)) throw new Error("bb mult must be > 0.");
          return multi("bb", { period: len(n), mult }, src(s), o);
        },
        stochRsi: (r: unknown, st: unknown, k: unknown, d: unknown, s?: unknown, o?: unknown) =>
          multi("stochRsi", { rsiPeriod: len(r), stochPeriod: len(st), k: len(k), d: len(d) }, src(s), o),
        crossover: (a: unknown, ap: unknown, b: unknown, bp: unknown) => cross(a, ap, b, bp, true),
        crossunder: (a: unknown, ap: unknown, b: unknown, bp: unknown) => cross(a, ap, b, bp, false),
      };

      const entry = (side: "long" | "short", opts: unknown): EntryOrder => {
        const o = (opts && typeof opts === "object" ? opts : {}) as OrderOptions;
        const pos = (v: unknown, name: string) => {
          if (v === undefined) return undefined;
          const n = Number(v);
          if (!(n > 0) || !Number.isFinite(n)) throw new Error(`${name} must be a positive number.`);
          return n;
        };
        const sizeType = o.sizeType ?? "percentEquity";
        if (!["percentEquity", "fixed", "riskPercent"].includes(sizeType)) throw new Error(`Unknown sizeType ${JSON.stringify(sizeType)}.`);
        const stopPct = pos(o.stopPct, "stopPct");
        const stopPrice = pos(o.stopPrice, "stopPrice");
        const stopAtr = pos(o.stopAtr, "stopAtr");
        const atr = stopAtr ? cache.indicator("atr", { period: 14 }).value[index] : null;
        const stop: EntryOrder["stop"] = stopPrice
          ? { kind: "price", value: stopPrice }
          : stopPct
            ? { kind: "pct", value: stopPct }
            : stopAtr && atr != null
              ? { kind: "dist", value: atr * stopAtr }
              : undefined;
        const takePct = pos(o.takePct, "takePct");
        const takePrice = pos(o.takePrice, "takePrice");
        const takeRR = pos(o.takeRR, "takeRR");
        const take: TakeLevel | undefined = takePrice
          ? { kind: "price", value: takePrice }
          : takePct
            ? { kind: "pct", value: takePct }
            : takeRR
              ? { kind: "rr", value: takeRR }
              : undefined;
        const trailPct = pos(o.trailPct, "trailPct");
        return {
          type: "entry",
          side,
          sizing: { type: sizeType, value: pos(o.size, "size") ?? 100 },
          stop,
          take,
          trail: trailPct ? { kind: "pct", value: trailPct } : undefined,
          reason: scriptReason(o.reason, side === "long" ? "Script: ctx.buy()" : "Script: ctx.sell()"),
        };
      };

      const bar = candles[index];
      const prices = priceCache[asset];
      const ctx = {
        bar: { ...bar },
        index,
        symbol,
        position: position ? (Object.freeze({ ...position }) as PositionView) : null,
        equity,
        cash,
        params,
        state: states[asset],
        price(s?: unknown, o?: unknown) {
          const source = src(s);
          let arr = prices.get(source);
          if (!arr) prices.set(source, (arr = priceSeries(candles, source)));
          const i = idx(o);
          return i >= 0 ? arr[i] : null;
        },
        buy(opts?: unknown) {
          order = entry("long", opts);
        },
        sell(opts?: unknown) {
          order = entry("short", opts);
        },
        close(reason?: unknown) {
          order = { type: "exit", reason: scriptReason(reason, "Script: ctx.close()") };
        },
        log(...values: unknown[]) {
          if (logs.length < MAX_LOGS) {
            const text = values.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" ");
            logs.push(`${new Date(bar.time * 1000).toISOString().slice(0, 16).replace("T", " ")} ${symbol}: ${text.slice(0, 300)}`);
          }
        },
      };

      try {
        onBar(ctx, ta);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`onBar failed on ${symbol} bar #${index} (${new Date(bar.time * 1000).toISOString().slice(0, 16)}): ${msg}`);
      }
      return order;
    },
  };
}
