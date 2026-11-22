import { describe, expect, it } from "vitest";
import type { Condition, Operand, StrategySpec } from "@/lib/strategy/spec";
import { SPEC_TEMPLATES } from "@/lib/strategy/templates";
import { conditionProblem } from "../server-alerts/ConditionRow";
import { readFileSync } from "node:fs";
import { ALERT_EDITOR_OVERLAY_ID, BAND_NOTE, entrySides, mapCondition, openAlertFromStrategy, strategyAlertDraft } from "./alertDraft";

describe("hand-off to the alert editor (strategy-36)", () => {
  it("opens the server-alerts editor sheet with the draft", () => {
    const calls: [string, unknown][] = [];
    const r = openAlertFromStrategy(SPEC_TEMPLATES[0].spec, "long", "SOLUSDT", "15m", (id, data) => calls.push([id, data]));
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(ALERT_EDITOR_OVERLAY_ID);
    expect(calls[0][1]).toMatchObject({ overlayTitle: "New alert · SOLUSDT · 15m", draft: { symbol: "SOLUSDT", interval: "15m" } });
    // The id must match the editor's registration.
    const editor = readFileSync(new URL("../server-alerts/AlertEditor.tsx", import.meta.url), "utf8");
    expect(editor).toContain(`EDITOR_OVERLAY_ID = "${ALERT_EDITOR_OVERLAY_ID}"`);
  });

  it("opens nothing when the rule can't be watched", () => {
    const calls: unknown[] = [];
    const spec: StrategySpec = {
      ...SPEC_TEMPLATES[0].spec,
      direction: "long",
      entry: { long: { type: "group", logic: "and", conditions: [{ type: "trend", operand: { type: "price", source: "close" }, op: "falling", bars: 2 }] } },
    };
    expect(openAlertFromStrategy(spec, "long", "X", "1h", (...a) => calls.push(a)).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

const ind = (indicator: string, params: Record<string, number>, output?: string): Operand => ({ type: "indicator", indicator, params, ...(output ? { output } : {}) }) as Operand;
const k = (value: number): Operand => ({ type: "const", value });
const close: Operand = { type: "price", source: "close" };
const cmp = (left: Operand, op: Extract<Condition, { type: "compare" }>["op"], right: Operand): Condition => ({ type: "compare", left, op, right });

describe("strategy rule to alert condition (strategy-36)", () => {
  it("maps moving-average crosses, flipping when the slow average is on the left", () => {
    expect(mapCondition(cmp(ind("ema", { period: 9 }), "crossesAbove", ind("ema", { period: 21 })))).toEqual({ kind: "ma_cross", ma: "ema", fast: 9, slow: 21, op: "crosses_above" });
    expect(mapCondition(cmp(ind("sma", { period: 50 }), "crossesAbove", ind("sma", { period: 10 })))).toEqual({ kind: "ma_cross", ma: "sma", fast: 10, slow: 50, op: "crosses_below" });
    expect(mapCondition(cmp(ind("ema", { period: 9 }), "crossesAbove", ind("sma", { period: 21 })))).toBeNull();
  });

  it("maps RSI, price, MACD, rate of change and Bollinger conditions", () => {
    expect(mapCondition(cmp(ind("rsi", { period: 14 }), "<", k(30)))).toEqual({ kind: "rsi", period: 14, op: "below", value: 30 });
    expect(mapCondition(cmp(k(70), "crossesBelow", ind("rsi", { period: 7 })))).toEqual({ kind: "rsi", period: 7, op: "crosses_above", value: 70 });
    expect(mapCondition(cmp(close, ">", k(65_000)))).toEqual({ kind: "price", op: "above", value: 65_000 });
    const macd = { fast: 12, slow: 26, signal: 9 };
    expect(mapCondition(cmp(ind("macd", macd, "macd"), "crossesAbove", ind("macd", macd, "signal")))).toEqual({ kind: "macd_cross", ...macd, op: "crosses_above" });
    expect(mapCondition(cmp(ind("macd", macd, "histogram"), "crossesBelow", k(0)))).toEqual({ kind: "macd_cross", ...macd, op: "crosses_below" });
    expect(mapCondition(cmp(ind("roc", { period: 5 }), ">", k(3)))).toEqual({ kind: "change", direction: "up", pct: 3, bars: 5 });
    expect(mapCondition(cmp(close, "<", ind("bb", { period: 20, mult: 2 }, "lower")))).toEqual({ kind: "bb_touch", period: 20, mult: 2, band: "lower" });
    expect(mapCondition(cmp(ind("bb", { period: 20, mult: 2 }, "upper"), "<", close))).toEqual({ kind: "bb_touch", period: 20, mult: 2, band: "upper" });
  });

  it("refuses what alerts cannot watch", () => {
    expect(mapCondition({ type: "trend", operand: close, op: "rising", bars: 3 })).toBeNull();
    expect(mapCondition(cmp(ind("atr", { period: 14 }), ">", k(100)))).toBeNull();
    expect(mapCondition(cmp({ type: "price", source: "close", offset: 1 }, ">", k(10)))).toBeNull();
  });

  it("builds a valid draft from every built-in template", () => {
    for (const t of SPEC_TEMPLATES) {
      for (const side of entrySides(t.spec)) {
        const r = strategyAlertDraft(t.spec, side, "BTCUSDT", "1h");
        expect(r.ok, `${t.spec.name} ${side}`).toBe(true);
        if (!r.ok) continue;
        expect(r.value.draft.evaluateOn).toBe("close");
        expect(r.value.draft.symbol).toBe("BTCUSDT");
        for (const c of r.value.draft.conditions) expect(conditionProblem(c)).toBeNull();
        expect(r.value.notes.includes(BAND_NOTE)).toBe(r.value.draft.conditions.some((c) => c.kind === "bb_touch"));
      }
    }
  });

  it("uses only the first OR branch and lists the rest", () => {
    const spec: StrategySpec = {
      ...SPEC_TEMPLATES[0].spec,
      direction: "long",
      entry: {
        long: {
          type: "group",
          logic: "or",
          conditions: [cmp(ind("rsi", { period: 14 }), "<", k(25)), cmp(close, ">", ind("ema", { period: 200 }))],
        },
      },
    };
    const r = strategyAlertDraft(spec, "long", "ETHUSDT", "4h");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.draft.conditions).toHaveLength(1);
    expect(r.value.skipped[0]).toMatch(/first OR branch/);
  });

  it("explains when nothing maps", () => {
    const spec: StrategySpec = {
      ...SPEC_TEMPLATES[0].spec,
      direction: "long",
      entry: { long: { type: "group", logic: "and", conditions: [{ type: "trend", operand: close, op: "rising", bars: 3 }] } },
    };
    const r = strategyAlertDraft(spec, "long", "ETHUSDT", "4h");
    expect(r.ok).toBe(false);
    expect(strategyAlertDraft(spec, "short", "ETHUSDT", "4h").ok).toBe(false);
  });
});
