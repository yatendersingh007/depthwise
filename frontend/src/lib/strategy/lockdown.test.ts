import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { runJob } from "./job";
import { BLOCKED_GLOBALS, lockDown } from "./lockdown";
import type { FunctionConstructorLike } from "./script";
import { SCRIPT_TEMPLATE } from "./templates";

const wave = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const c = 100 + 20 * Math.sin(i / 15) + i * 0.05;
    const o = 100 + 20 * Math.sin((i - 1) / 15) + (i - 1) * 0.05;
    return { time: 1_700_000_000 + i * 3600, open: o, high: Math.max(o, c) + 0.5, low: Math.min(o, c) - 0.5, close: c, volume: 1 };
  });

/** A fresh realm standing in for the worker's global scope. */
function realm() {
  const context = vm.createContext({ fetch: () => null, setTimeout: () => 0 });
  const g = vm.runInContext("globalThis", context) as Record<string, unknown>;
  const Fn = vm.runInContext("Function", context) as FunctionConstructorLike;
  const protos = vm.runInContext(
    "[Function.prototype, Object.getPrototypeOf(async function () {}), Object.getPrototypeOf(function* () {}), Object.getPrototypeOf(async function* () {})]",
    context,
  ) as object[];
  return { context, g, Fn, protos };
}

describe("strategy worker lockdown", () => {
  it("removes blocked globals and Function constructors without throwing", () => {
    const { context, g, protos } = realm();
    expect(() => lockDown(g, protos)).not.toThrow();
    for (const name of BLOCKED_GLOBALS) expect(g[name]).toBeUndefined();
    expect(vm.runInContext("(function () {}).constructor", context)).toBeUndefined();
    expect(vm.runInContext("(async function () {}).constructor", context)).toBeUndefined();
    expect(vm.runInContext("(function* () {}).constructor", context)).toBeUndefined();
  });

  it("still runs a script job with the Function constructor captured before lockdown", () => {
    const { g, Fn, protos } = realm();
    lockDown(g, protos);
    const out = runJob(
      {
        source: { kind: "script", script: { code: SCRIPT_TEMPLATE.code, params: SCRIPT_TEMPLATE.params } },
        assets: [{ symbol: "TESTUSDT", candles: wave(300), tickSize: 0.01 }],
        config: { capital: 10_000, commissionPct: 0, slippageBps: 0, slippageTicks: 0, fill: "nextOpen" },
        intervalSec: 3600,
      },
      Fn,
    );
    expect(out.result.trades.length).toBeGreaterThan(0);
  });
});
