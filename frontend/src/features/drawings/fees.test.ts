import { describe, expect, it } from "vitest";
import { plannerFigures, riskQty, roundTripFee } from "./geometry";
import { plannerCard } from "./paint";

const fmt = (p: number) => p.toFixed(2);
const pending = { status: "pending" as const, time: null, price: null };
const sizing = { account: 10_000, risk: 1, mode: "pct" as const };

describe("trade planner fees and quantity precision", () => {
  it("still gives the spec case without a fee: qty 20, risk 100, reward 200, R:R 2.00", () => {
    const f = plannerFigures("long", 100, 110, 95, { sizing, tick: 0.01 });
    expect(f).toMatchObject({ qty: 20, riskMoney: 100, rewardMoney: 200, feeAtTarget: 0, feeAtStop: 0 });
    expect(f.rr?.toFixed(2)).toBe("2.00");
  });

  it("charges the fee on entry and exit value", () => {
    expect(roundTripFee(100, 110, 20, 0.1)).toBeCloseTo(4.2);
    expect(roundTripFee(100, 95, 20, 0)).toBe(0);
  });

  it("sizes so the loss at the stop, fees included, stays within the risk", () => {
    const qty = riskQty(10_000, 1, "pct", 100, 95, 4, 0.1);
    // 100 / (5 + 195 × 0.001) = 19.249…
    expect(qty).toBe(19.2492);
    const f = plannerFigures("long", 100, 110, 95, { sizing, tick: 0.01, fee: 0.1 });
    expect(f.qty).toBe(qty);
    expect(f.riskMoney).toBeLessThanOrEqual(100);
    expect(f.riskMoney).toBeGreaterThan(99.99);
    // Net R:R: (10 − 0.21) / (5 + 0.195)
    expect(f.rr).toBeCloseTo(9.79 / 5.195, 6);
    expect(f.rewardMoney).toBeCloseTo(qty * 10 - roundTripFee(100, 110, qty, 0.1), 9);
  });

  it("rounds a risk-sized quantity down to the lot precision", () => {
    expect(riskQty(1000, 1, "pct", 3, 0, 0)).toBe(3);
    expect(riskQty(1000, 1, "pct", 3, 0, 2)).toBe(3.33);
    expect(plannerFigures("short", 100, 90, 103, { sizing, tick: 0.01, qtyDecimals: 0 }).qty).toBe(33);
    expect(plannerFigures("short", 100, 90, 103, { sizing, tick: 0.01, qtyDecimals: 1 }).qty).toBe(33.3);
  });

  it("lists fees on the card only when there is one, and nets them out of an open trade", () => {
    const plain = plannerCard("long", { entry: 100, target: 110, stop: 95 }, plannerFigures("long", 100, 110, 95, { qty: 2, tick: 0.01 }), pending, fmt);
    expect(plain.rows.map((r) => r.label)).not.toContain("Fees");
    const f = plannerFigures("long", 100, 110, 95, { qty: 2, tick: 0.01, fee: 0.1 });
    const card = plannerCard("long", { entry: 100, target: 110, stop: 95 }, f, { status: "open", time: 1, price: 105 }, fmt, undefined, 0.1);
    expect(card.rows.find((r) => r.label === "Fees")?.value).toBe("0.1% per fill · 0.42 at target · 0.39 at stop");
    // Open at 105: +10.00 gross, minus 0.41 of fees.
    expect(card.rows.find((r) => r.label === "P&L")?.value).toBe("Open +9.59");
  });
});
