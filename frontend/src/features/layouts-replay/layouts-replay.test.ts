import { describe, expect, it } from "vitest";
import { newAccount, placeOrder } from "../../lib/paper";
import { DEFAULT_INDICATORS } from "../../lib/indicatorModel";
import type { Candle, ChartConfig } from "../../lib/types";
import { barAtOrBefore, barCloseTime, formatCountdown, intervalToReach, rangeStart } from "./chart/time";
import { barPath, downsample, mergeCandles, replayStats, runBar } from "./replay/engine";
import {
  DEFAULT_SYNC,
  duplicateLayout,
  linkedCells,
  makeLayout,
  noLinks,
  propagateLinks,
  removeLayout,
  restoreLayouts,
  uniqueName,
  type LayoutsState,
  type LinkGroup,
} from "./layouts/model";

const cfg = (symbol: string, interval: ChartConfig["interval"] = "1h"): ChartConfig => ({
  symbol,
  interval,
  indicators: [...DEFAULT_INDICATORS],
  chartType: "candles",
  scale: "normal",
});
const bar = (time: number, open: number, high: number, low: number, close: number): Candle => ({ time, open, high, low, close, volume: 1 });

describe("layouts model", () => {
  const links = (...g: (LinkGroup | null)[]) => [...g, ...noLinks()].slice(0, 8);

  it("spreads a linked cell's symbol to its group only", () => {
    const prev = [cfg("BTCUSDT"), cfg("ETHUSDT"), cfg("SOLUSDT"), cfg("BNBUSDT")];
    const next = prev.map((c, i) => (i === 0 ? { ...c, symbol: "XRPUSDT" } : c));
    const out = propagateLinks(prev, next, links(1, 1, null, 2), DEFAULT_SYNC, 4, 0);
    expect(out?.map((c) => c.symbol)).toEqual(["XRPUSDT", "XRPUSDT", "SOLUSDT", "BNBUSDT"]);
  });

  it("ignores interval changes unless interval sync is on, and cells past the grid", () => {
    const prev = [cfg("BTCUSDT"), cfg("ETHUSDT"), cfg("SOLUSDT")];
    const next = [cfg("BTCUSDT", "4h"), cfg("ETHUSDT"), cfg("SOLUSDT")];
    expect(propagateLinks(prev, next, links(1, 1, 1), DEFAULT_SYNC, 3, 0)).toBeNull();
    const out = propagateLinks(prev, next, links(1, 1, 1), { ...DEFAULT_SYNC, interval: true }, 2, 0);
    expect(out?.map((c) => c.interval)).toEqual(["4h", "4h", "1h"]);
  });

  it("lets the focused cell win when two cells of a group change", () => {
    const prev = [cfg("BTCUSDT"), cfg("ETHUSDT")];
    const next = [cfg("SOLUSDT"), cfg("XRPUSDT")];
    expect(propagateLinks(prev, next, links(3, 3), DEFAULT_SYNC, 2, 1)?.map((c) => c.symbol)).toEqual(["XRPUSDT", "XRPUSDT"]);
  });

  it("finds linked cells", () => {
    expect(linkedCells(links(1, null, 1, 1), 0, 3)).toEqual([2]);
    expect(linkedCells(links(null, 1), 0, 2)).toEqual([]);
  });

  it("creates, duplicates and removes layouts", () => {
    const a = makeLayout("Default", "2", [cfg("BTCUSDT"), cfg("ETHUSDT")], 1);
    let s: LayoutsState = { activeId: a.id, items: [a], countdown: true };
    s = duplicateLayout(s, a.id, 2);
    expect(s.items).toHaveLength(2);
    expect(s.items[1].name).toBe("Default copy");
    expect(s.activeId).toBe(s.items[1].id);
    s.items[1].charts[0].symbol = "DOGEUSDT";
    expect(a.charts[0].symbol).toBe("BTCUSDT"); // deep copy
    s = removeLayout(s, s.activeId);
    expect(s.items).toHaveLength(1);
    expect(s.activeId).toBe(a.id);
    expect(removeLayout(s, a.id)).toBe(s); // the last one stays
  });

  it("names new layouts uniquely", () => {
    const items = [makeLayout("Layout", "1", [], 0), makeLayout("Layout 2", "1", [], 0)];
    expect(uniqueName(items, "Layout")).toBe("Layout 3");
    expect(uniqueName(items, "Scalping")).toBe("Scalping");
  });

  it("restores only well-formed saved layouts", () => {
    expect(restoreLayouts(null)).toBeNull();
    expect(restoreLayouts({ items: [{ id: 1 }] })).toBeNull();
    const s = restoreLayouts({
      activeId: "missing",
      items: [{ id: "a", name: "  Swing  ", grid: "6", charts: [cfg("BTCUSDT"), null], links: [1, 9, "x"], sync: { time: true } }],
    });
    expect(s?.activeId).toBe("a");
    expect(s?.items[0].name).toBe("Swing");
    expect(s?.items[0].charts).toHaveLength(1);
    expect(s?.items[0].links.slice(0, 3)).toEqual([1, null, null]);
    expect(s?.items[0].sync).toEqual({ ...DEFAULT_SYNC, time: true });
    expect(s?.countdown).toBe(true);
  });
});

describe("chart time helpers", () => {
  it("finds the bar at or before a time", () => {
    const list = [bar(100, 1, 1, 1, 1), bar(200, 1, 1, 1, 1), bar(300, 1, 1, 1, 1)];
    expect(barAtOrBefore(list, 50)).toBe(-1);
    expect(barAtOrBefore(list, 200)).toBe(1);
    expect(barAtOrBefore(list, 299)).toBe(1);
    expect(barAtOrBefore(list, 1e9)).toBe(2);
  });

  it("closes monthly bars on calendar months", () => {
    const feb = Date.UTC(2024, 1, 1) / 1000;
    expect(barCloseTime(feb, "1M")).toBe(Date.UTC(2024, 2, 1) / 1000);
    expect(barCloseTime(3600, "1h")).toBe(7200);
  });

  it("formats countdowns", () => {
    expect(formatCountdown(42)).toBe("00:42");
    expect(formatCountdown(3 * 3600 + 4 * 60 + 5)).toBe("3:04:05");
    expect(formatCountdown(2 * 86400 + 3 * 3600)).toBe("2d 03h");
    expect(formatCountdown(-5)).toBe("00:00");
  });

  it("computes range starts", () => {
    const now = Date.UTC(2026, 10, 21, 12) / 1000;
    expect(rangeStart("1D", now)).toBe(now - 86400);
    expect(rangeStart("YTD", now)).toBe(Date.UTC(2026, 0, 1) / 1000);
    expect(rangeStart("3M", now)).toBe(Date.UTC(2026, 7, 21, 12) / 1000);
    expect(rangeStart("All", now)).toBe(0);
  });

  it("picks a timeframe coarse enough to reach a date", () => {
    const now = 1_800_000_000;
    expect(intervalToReach("1h", now - 100 * 3600, now, 5000)).toBe("1h");
    expect(intervalToReach("1m", now - 365 * 86400, now, 5000)).toBe("2h");
    expect(intervalToReach("1d", now - 10, now, 5000)).toBe("1d"); // never finer than the current one
  });
});

describe("replay engine", () => {
  it("walks a bar open → near extreme → far extreme → close", () => {
    expect(barPath(bar(0, 10, 12, 9, 11))).toEqual([10, 9, 12, 11]);
    expect(barPath(bar(0, 10, 12, 9, 9.5))).toEqual([10, 12, 9, 9.5]);
  });

  it("fills a working limit when a later bar trades through it", () => {
    const placed = placeOrder(newAccount(10_000, 0), { symbol: "BTCUSDT", side: "buy", type: "limit", qty: 1, price: 95 }, 100, 0);
    expect(placed.account.orders).toHaveLength(1);
    const miss = runBar(placed.account, "BTCUSDT", bar(60, 100, 101, 96, 99));
    expect(miss.account.orders).toHaveLength(1);
    const hit = runBar(miss.account, "BTCUSDT", bar(120, 99, 100, 94, 97));
    expect(hit.account.orders).toHaveLength(0);
    expect(hit.account.positions.BTCUSDT?.avgPrice).toBe(95);
    expect(hit.account.fills[0].time).toBe(120_000);
    expect(hit.events[0].kind).toBe("fill");
  });

  it("on an up bar, the dip reaches the stop loss before the rally reaches the target", () => {
    const acc = placeOrder(newAccount(10_000, 0), { symbol: "X", side: "buy", type: "market", qty: 10, sl: 90, tp: 110 }, 100, 0).account;
    const r = runBar(acc, "X", bar(60, 100, 111, 89, 105));
    expect(r.account.positions.X).toBeUndefined();
    expect(r.account.fills[0].reason).toBe("sl");
    expect(r.account.fills[0].price).toBe(90);
  });

  it("fills beyond the level only when the bar gaps through it at the open", () => {
    const acc = placeOrder(newAccount(10_000, 0), { symbol: "X", side: "buy", type: "market", qty: 1, sl: 90 }, 100, 0).account;
    const r = runBar(acc, "X", bar(60, 85, 88, 84, 86));
    expect(r.account.fills[0].price).toBe(85);
  });

  it("summarizes trades, drawdown and buy & hold", () => {
    let acc = placeOrder(newAccount(1000, 0), { symbol: "X", side: "buy", type: "market", qty: 1, tp: 120 }, 100, 0).account;
    acc = runBar(acc, "X", bar(60, 100, 125, 99, 121)).account;
    const s = replayStats(
      acc,
      [
        { time: 0, equity: 1000 },
        { time: 1, equity: 1100 },
        { time: 2, equity: 990 },
        { time: 3, equity: 1020 },
      ],
      100,
      150,
      3,
    );
    expect(s.trades).toBe(1);
    expect(s.wins).toBe(1);
    expect(s.winRate).toBe(100);
    expect(s.net).toBe(20);
    expect(s.best).toBe(20); // the target filled at its level, not at the bar high
    expect(s.maxDrawdownPct).toBeCloseTo(10);
    expect(s.buyHoldPct).toBe(50);
  });

  it("merges candles by time and downsamples curves", () => {
    const merged = mergeCandles([bar(2, 1, 1, 1, 1), bar(1, 1, 1, 1, 1)], [bar(2, 5, 5, 5, 5)]);
    expect(merged.map((c) => [c.time, c.close])).toEqual([
      [1, 1],
      [2, 5],
    ]);
    const d = downsample(Array.from({ length: 1000 }, (_, i) => i), 5);
    expect(d).toEqual([0, 250, 500, 749, 999]);
    expect(downsample([1, 2], 5)).toEqual([1, 2]);
  });
});
