import { describe, expect, it } from "vitest";
import { plannerFigures } from "./geometry";
import { normalizeDrawing } from "./model";
import { plannerText } from "./paint";

const fmt = (p: number) => p.toFixed(2);

describe("trade planner card", () => {
  it("shows distance in price, %, ticks and money, plus qty and R:R for the spec case", () => {
    const sizing = { account: 10_000, risk: 1, mode: "pct" as const };
    const f = plannerFigures("long", 100, 110, 95, { sizing, tick: 0.01 });
    const t = plannerText("long", { entry: 100, target: 110, stop: 95 }, f, { status: "pending", time: null, price: null }, fmt, sizing);
    expect(t.target[0]).toBe("Target 110.00  +10.00 (+10.00%) · 1,000 ticks");
    expect(t.target[1]).toBe("Reward +200.00");
    expect(t.stop[0]).toBe("Stop 95.00  −5.00 (−5.00%) · 500 ticks");
    expect(t.stop[1]).toBe("Risk −100.00");
    expect(t.center[0]).toBe("Long 100.00 · Qty 20 (1% of 10,000.00)");
    expect(t.center[1]).toBe("R:R 2.00 · Not started");
  });

  it("spells out the side and the open P&L of a running short", () => {
    const f = plannerFigures("short", 100, 90, 105, { qty: 2, tick: 0.01 });
    const t = plannerText("short", { entry: 100, target: 90, stop: 105 }, f, { status: "open", time: 1, price: 97 }, fmt);
    expect(t.center[0]).toBe("Short 100.00 · Qty 2");
    expect(t.center[1]).toBe("R:R 2.00 · Open +6.00");
  });
});

describe("trade planner sizing storage", () => {
  const base = { id: "p", type: "long", points: [{ time: 1, price: 100 }] };

  it("keeps valid sizing and drops unusable values", () => {
    expect(normalizeDrawing({ ...base, sizing: { account: 10_000, risk: 1, mode: "pct" } })?.sizing).toEqual({ account: 10_000, risk: 1, mode: "pct" });
    expect(normalizeDrawing({ ...base, sizing: { account: 10_000, risk: 25, mode: "amount" } })?.sizing?.mode).toBe("amount");
    expect(normalizeDrawing({ ...base, sizing: { account: -1, risk: 1, mode: "pct" } })?.sizing).toBeUndefined();
    expect(normalizeDrawing({ ...base, sizing: { account: 100, risk: 150, mode: "pct" } })?.sizing).toBeUndefined();
  });
});
