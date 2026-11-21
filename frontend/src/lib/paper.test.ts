import { describe, expect, it } from "vitest";
import {
  applyFill,
  cancelOrder,
  chartLines,
  closePosition,
  moveOrder,
  newAccount,
  onPrice,
  placeOrder,
  restoreAccount,
  setBracket,
  summarize,
  type OrderRequest,
  type PaperAccount,
} from "./paper";

const NOW = 1_700_000_000_000;
const SYM = "BTCUSDT";
/** Fee-free account so P&L assertions stay exact; fees get their own test. */
const fresh = () => newAccount(10_000, 0);
const order = (over: Partial<OrderRequest>): OrderRequest => ({ symbol: SYM, side: "buy", type: "market", qty: 1, ...over });

function mustPlace(acc: PaperAccount, req: OrderRequest, last: number) {
  const r = placeOrder(acc, req, last, NOW);
  expect(r.error).toBeUndefined();
  return r.account;
}

describe("placeOrder", () => {
  it("fills a market order at the last price and charges the fee", () => {
    const r = placeOrder(newAccount(10_000, 0.1), order({}), 100, NOW);
    expect(r.error).toBeUndefined();
    expect(r.account.positions[SYM]).toMatchObject({ qty: 1, avgPrice: 100 });
    expect(r.account.balance).toBeCloseTo(9999.9);
    expect(r.account.fills[0]).toMatchObject({ side: "buy", price: 100, reason: "market", fee: 0.1 });
    expect(r.events).toHaveLength(1);
    expect(r.events[0].kind).toBe("fill");
  });

  it.each([
    ["a zero quantity", order({ qty: 0 }), 100, "Enter a quantity above 0"],
    ["no live price", order({}), undefined, "Waiting for a live price"],
    ["a limit without price", order({ type: "limit" }), 100, "Enter a price above 0"],
    ["a buy stop below the market", order({ type: "stop", price: 90 }), 100, "A buy stop must be above"],
    ["a stop loss above a long entry", order({ sl: 110 }), 100, "Stop loss must be below"],
    ["a take profit below a long entry", order({ tp: 90 }), 100, "Take profit must be above"],
    ["exposure above equity", order({ qty: 101 }), 100, "Not enough margin"],
  ])("rejects %s and leaves the account unchanged", (_label, req, last, message) => {
    const acc = fresh();
    const r = placeOrder(acc, req, last, NOW);
    expect(r.error).toContain(message);
    expect(r.account).toBe(acc);
  });

  it("fills a marketable limit at the better of limit and market", () => {
    const acc = mustPlace(fresh(), order({ type: "limit", price: 105 }), 100);
    expect(acc.positions[SYM].avgPrice).toBe(100);
    expect(acc.orders).toHaveLength(0);
  });

  it("rests a passive limit and fills it when the price trades through", () => {
    const acc = mustPlace(fresh(), order({ type: "limit", price: 95 }), 100);
    expect(acc.orders).toHaveLength(1);
    expect(onPrice(acc, SYM, 96, NOW).account.orders).toHaveLength(1);
    const r = onPrice(acc, SYM, 94, NOW);
    expect(r.account.orders).toHaveLength(0);
    expect(r.account.positions[SYM]).toMatchObject({ qty: 1, avgPrice: 94 });
    expect(r.events[0].title).toContain("Limit order filled");
  });

  it("triggers a stop at the market price", () => {
    const acc = mustPlace(fresh(), order({ type: "stop", price: 110 }), 100);
    const r = onPrice(acc, SYM, 112, NOW);
    expect(r.account.positions[SYM].avgPrice).toBe(112);
    expect(r.account.fills[0].reason).toBe("stop");
  });

  it("allows reducing a position even when fully margined", () => {
    const acc = mustPlace(fresh(), order({ qty: 100 }), 100);
    expect(placeOrder(acc, order({ side: "sell", qty: 100 }), 100, NOW).error).toBeUndefined();
  });
});

describe("applyFill netting", () => {
  it("averages entries when adding", () => {
    let acc = mustPlace(fresh(), order({}), 100);
    acc = mustPlace(acc, order({}), 110);
    expect(acc.positions[SYM]).toMatchObject({ qty: 2, avgPrice: 105 });
  });

  it("realizes P&L when reducing and removes a closed position", () => {
    let acc = mustPlace(fresh(), order({ qty: 2 }), 100);
    acc = mustPlace(acc, order({ side: "sell", qty: 1 }), 110);
    expect(acc.positions[SYM].qty).toBe(1);
    expect(acc.balance).toBeCloseTo(10_010);
    acc = mustPlace(acc, order({ side: "sell", qty: 1 }), 90);
    expect(acc.positions[SYM]).toBeUndefined();
    expect(acc.balance).toBeCloseTo(10_000);
  });

  it("flips a long into a short at the fill price", () => {
    let acc = mustPlace(fresh(), order({}), 100);
    acc = mustPlace(acc, order({ side: "sell", qty: 3 }), 120);
    expect(acc.positions[SYM]).toMatchObject({ qty: -2, avgPrice: 120 });
    expect(acc.balance).toBeCloseTo(10_020);
  });

  it("caps the fill history", () => {
    let acc = fresh();
    for (let i = 0; i < 510; i++) {
      acc = applyFill(acc, { symbol: SYM, side: i % 2 ? "sell" : "buy", qty: 1, price: 100, reason: "market", time: NOW + i }).account;
    }
    expect(acc.fills).toHaveLength(500);
  });
});

describe("brackets", () => {
  it("closes at the market when the stop loss is hit", () => {
    const acc = mustPlace(fresh(), order({ sl: 90, tp: 120 }), 100);
    const r = onPrice(acc, SYM, 89, NOW);
    expect(r.account.positions[SYM]).toBeUndefined();
    expect(r.account.fills[0]).toMatchObject({ reason: "sl", price: 89, pnl: -11 });
  });

  it("closes at the target (or better) when take profit is hit", () => {
    const acc = mustPlace(fresh(), order({ sl: 90, tp: 120 }), 100);
    expect(onPrice(acc, SYM, 125, NOW).account.fills[0]).toMatchObject({ reason: "tp", price: 125 });
  });

  it("protects shorts in the opposite direction", () => {
    const acc = mustPlace(fresh(), order({ side: "sell", sl: 110, tp: 80 }), 100);
    expect(onPrice(acc, SYM, 111, NOW).account.fills[0]).toMatchObject({ reason: "sl", side: "buy", pnl: -11 });
  });

  it("sets and clears brackets", () => {
    let acc = mustPlace(fresh(), order({}), 100);
    acc = setBracket(acc, SYM, { sl: 95, tp: 130 });
    expect(acc.positions[SYM]).toMatchObject({ sl: 95, tp: 130 });
    acc = setBracket(acc, SYM, { sl: null });
    expect(acc.positions[SYM].sl).toBeUndefined();
    expect(acc.positions[SYM].tp).toBe(130);
    expect(setBracket(acc, "ETHUSDT", { sl: 1 })).toBe(acc);
  });
});

describe("account helpers", () => {
  it("summarizes equity, unrealized P&L and available margin", () => {
    const acc = mustPlace(fresh(), order({ qty: 50 }), 100);
    const s = summarize(acc, { [SYM]: 110 });
    expect(s.unrealized).toBeCloseTo(500);
    expect(s.equity).toBeCloseTo(10_500);
    expect(s.margin).toBeCloseTo(5000);
    expect(s.available).toBeCloseTo(5500);
  });

  it("closes a position at the last price", () => {
    const acc = mustPlace(fresh(), order({}), 100);
    expect(closePosition(acc, SYM, undefined, NOW).error).toBe("Waiting for a live price");
    const r = closePosition(acc, SYM, 105, NOW);
    expect(r.account.positions[SYM]).toBeUndefined();
    expect(r.account.fills[0]).toMatchObject({ reason: "close", pnl: 5 });
  });

  it("moves and cancels working orders", () => {
    const acc = mustPlace(fresh(), order({ type: "limit", price: 90 }), 100);
    const id = acc.orders[0].id;
    expect(moveOrder(acc, id, 92).orders[0].price).toBe(92);
    expect(moveOrder(acc, id, -1)).toBe(acc);
    expect(cancelOrder(acc, id).orders).toHaveLength(0);
  });

  it("restores only well-formed saved state", () => {
    expect(restoreAccount(null)).toEqual(newAccount());
    expect(restoreAccount({ balance: "lots" })).toEqual(newAccount());
    const saved = mustPlace(fresh(), order({}), 100);
    expect(restoreAccount(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    expect(restoreAccount({ balance: 5, startBalance: 5, orders: "x" }).orders).toEqual([]);
  });

  it("draws position, bracket and order lines for the symbol only", () => {
    let acc = mustPlace(fresh(), order({ sl: 90, tp: 120 }), 100);
    acc = mustPlace(acc, order({ type: "limit", price: 80, qty: 1 }), 100);
    acc = mustPlace(acc, order({ symbol: "ETHUSDT", type: "limit", price: 1, qty: 1 }), 2);
    const lines = chartLines(acc, SYM, 110);
    expect(lines.map((l) => l.id.split(":")[0])).toEqual(["pos", "sl", "tp", "ord"]);
    expect(lines[0].label).toContain("Long");
    expect(lines[0].label).toContain("+10.00");
  });
});
