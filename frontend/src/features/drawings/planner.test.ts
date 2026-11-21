import { describe, expect, it } from "vitest";
import { flipPlannerPoints, plannerFigures } from "./geometry";
import { normalizeDrawing } from "./model";
import { plannerCard } from "./paint";

const fmt = (p: number) => p.toFixed(2);
const row = (card: ReturnType<typeof plannerCard>, label: string) => card.rows.find((r) => r.label === label)?.value;

describe("trade planner card", () => {
  it("shows distance in price, %, ticks and money, plus qty and R:R for the spec case", () => {
    const sizing = { account: 10_000, risk: 1, mode: "pct" as const };
    const f = plannerFigures("long", 100, 110, 95, { sizing, tick: 0.01 });
    const c = plannerCard("long", { entry: 100, target: 110, stop: 95 }, f, { status: "pending", time: null, price: null }, fmt, sizing);
    expect(c.title).toBe("Long from 100.00");
    expect(c.rows.map((r) => r.label)).toEqual(["Target", "Stop", "Qty", "R:R", "P&L"]);
    expect(row(c, "Target")).toBe("110.00  +10.00 (+10.00%) · 1,000 ticks · +200.00");
    expect(row(c, "Stop")).toBe("95.00  −5.00 (−5.00%) · 500 ticks · −100.00");
    expect(row(c, "Qty")).toBe("20 (1% of 10,000.00)");
    expect(row(c, "R:R")).toBe("2.00");
    expect(row(c, "P&L")).toBe("Not started");
  });

  it("spells out the side and the open P&L of a running short", () => {
    const f = plannerFigures("short", 100, 90, 105, { qty: 2, tick: 0.01 });
    const c = plannerCard("short", { entry: 100, target: 90, stop: 105 }, f, { status: "open", time: 1, price: 97 }, fmt);
    expect(c.title).toBe("Short from 100.00");
    expect(row(c, "Qty")).toBe("2");
    expect(row(c, "P&L")).toBe("Open +6.00");
  });

  it("names a hit level and its money", () => {
    const f = plannerFigures("long", 100, 110, 95, { qty: 1, tick: 0.01 });
    const c = plannerCard("long", { entry: 100, target: 110, stop: 95 }, f, { status: "stop", time: 1, price: 95 }, fmt);
    expect(row(c, "P&L")).toBe("Stop hit −5.00");
  });
});

describe("trade planner side switch", () => {
  it("mirrors target and stop around the entry, keeping the distances", () => {
    const long = [
      { time: 1, price: 100 },
      { time: 9, price: 110 },
      { time: 9, price: 95 },
    ];
    expect(flipPlannerPoints(long)).toEqual([
      { time: 1, price: 100 },
      { time: 9, price: 90 },
      { time: 9, price: 105 },
    ]);
    expect(flipPlannerPoints(flipPlannerPoints(long))).toEqual(long);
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
