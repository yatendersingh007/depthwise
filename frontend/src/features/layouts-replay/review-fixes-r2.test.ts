import { describe, expect, it } from "vitest";
import { accountCurrencyFor, defaultBalanceFor, newAccount, placeOrder } from "@/lib/paper";
import { badgeTop, BADGE_TOP } from "./replay/badge";
import { reclampDrag } from "./replay/drag";
import { REPLAY_BALANCE } from "./replay/engine";
import { replayAccount } from "./replay/store";

describe("paper accounts in the pair's own currency", () => {
  it("knows which currency a pair settles in", () => {
    expect(accountCurrencyFor("BTCUSDT")).toBe("USDT");
    expect(accountCurrencyFor("BTCUSDC")).toBe("USDC");
    expect(accountCurrencyFor("ETHBTC")).toBe("BTC");
    expect(accountCurrencyFor("BTCFDUSD")).toBe("FDUSD");
    expect(accountCurrencyFor("NSE:RELIANCE")).toBe("USDT"); // unserved: never traded, default kept
  });

  it("starts crypto-quoted accounts with a sensible balance", () => {
    expect(defaultBalanceFor("USDT")).toBe(10_000);
    expect(defaultBalanceFor("EUR")).toBe(10_000);
    expect(defaultBalanceFor("BTC")).toBe(1);
    expect(defaultBalanceFor("eth", 20_000)).toBe(20);
  });

  it("opens Rewind on a non-USDT pair in that pair's currency, so it can be traded", () => {
    for (const symbol of ["BTCUSDC", "ETHBTC", "BTCFDUSD", "BTCEUR"]) {
      const acc = replayAccount(symbol);
      expect(acc.currency, symbol).toBe(accountCurrencyFor(symbol));
      const price = symbol === "ETHBTC" ? 0.03 : 50_000;
      const r = placeOrder(acc, { symbol, side: "buy", type: "market", qty: symbol === "ETHBTC" ? 1 : 0.01 }, price, Date.now());
      expect(r.error, symbol).toBeUndefined();
    }
    expect(replayAccount("BTCUSDT")).toMatchObject({ currency: "USDT", startBalance: REPLAY_BALANCE });
  });

  it("a USDT account still refuses a USDC pair (the ticket offers to switch)", () => {
    const r = placeOrder(newAccount(), { symbol: "BTCUSDC", side: "buy", type: "market", qty: 0.01 }, 50_000, Date.now());
    expect(r.error).toBe("This paper account settles in USDT; BTCUSDC is priced in USDC");
  });
});

describe("Rewind badge placement", () => {
  const badge = { left: 145, right: 421, height: 19 };

  it("stays on its resting row when nothing is there", () => {
    expect(badgeTop(badge, [])).toBe(BADGE_TOP);
    // A legend that ends left of the badge does not move it.
    expect(badgeTop(badge, [{ left: 10, right: 140, top: 8, bottom: 30 }])).toBe(BADGE_TOP);
  });

  it("drops under the OHLC legend it would cover (2x2 grid cell)", () => {
    // Measured on a 2x2 grid: the legend spans x6-413, y8-50; the badge x145-421 at y6.
    const legend = { left: 6, right: 413, top: 8, bottom: 50 };
    expect(badgeTop(badge, [legend])).toBe(54);
  });

  it("also clears the indicator legend under it when that reaches across", () => {
    const legend = { left: 6, right: 413, top: 8, bottom: 50 };
    const ix = { left: 10, right: 300, top: 54, bottom: 130 };
    expect(badgeTop(badge, [legend, ix])).toBe(134);
    // A narrow indicator legend that stops left of the badge leaves it right under the OHLC row.
    expect(badgeTop(badge, [legend, { ...ix, right: 120 }])).toBe(54);
  });

  it("ignores empty (hidden) boxes", () => {
    expect(badgeTop(badge, [{ left: 0, right: 0, top: 0, bottom: 0 }])).toBe(BADGE_TOP);
  });

  // A follower's badge first renders without its date, then widens leftwards (right edge fixed beside
  // the price axis) under the legend; CellOverlay re-runs badgeTop in the same commit as the text
  // change, so the answer has to flip with the width and flip back when the badge narrows again.
  it("re-docks when the badge grows leftwards under a legend, and rises again when it shrinks", () => {
    const legend = { left: 6, right: 340, top: 8, bottom: 50 };
    const right = 536;
    const short = { left: right - 194, right, height: 19 }; // "Rewind · linked" (starts right of the legend)
    const long = { left: right - 276, right, height: 19 }; // "... · 23 Nov 26, 19:00 UTC" (reaches into it)
    expect(badgeTop(short, [legend])).toBe(BADGE_TOP);
    expect(badgeTop(long, [legend])).toBe(54);
    expect(badgeTop(short, [legend])).toBe(BADGE_TOP);
  });

  it("re-docks when the price axis widens and pushes the badge left", () => {
    const legend = { left: 6, right: 413, top: 8, bottom: 50 };
    // The badge sits `axisW + 6` left of a 600px-wide cell's right edge (styles.css `right: calc(var(--lr-axis-w) + 6px)`).
    const at = (axisW: number) => ({ left: 600 - axisW - 6 - 100, right: 600 - axisW - 6, height: 19 });
    expect(badgeTop(at(64), [legend])).toBe(BADGE_TOP); // x430-530, right of the legend's edge at 413
    expect(badgeTop(at(120), [legend])).toBe(54); // x374-474 now reaches under it
  });
});

describe("Rewind bar re-clamp on resize", () => {
  const big = { cellW: 700, cellH: 600, barW: 300, barH: 44 };

  it("leaves a docked bar docked and an in-bounds bar untouched (same object)", () => {
    expect(reclampDrag(null, big)).toBeNull();
    const o = { x: 40, y: -200 };
    expect(reclampDrag(o, big)).toBe(o);
  });

  it("pulls a bar dragged up back inside a cell that shrank", () => {
    // The dock opened: the 4-grid cell went from 600 to 150 px tall.
    const shrunk = { ...big, cellH: 150 };
    expect(reclampDrag({ x: 40, y: -400 }, shrunk)).toEqual({ x: 40, y: -95 });
    expect(reclampDrag({ x: 900, y: -100 }, { ...big, cellW: 400 })).toEqual({ x: 44, y: -100 });
  });

  it("re-docks the bar when the cell is shorter than the bar", () => {
    expect(reclampDrag({ x: 40, y: -60 }, { ...big, cellH: 50, barH: 84 })).toBeNull();
    expect(reclampDrag({ x: 40, y: -60 }, { ...big, cellW: 250 })).toBeNull();
  });
});
