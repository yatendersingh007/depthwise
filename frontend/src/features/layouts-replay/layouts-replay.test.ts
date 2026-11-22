import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChartFeed } from "../../lib/chartFeed";
import { newAccount, placeOrder } from "../../lib/paper";
import { DEFAULT_INDICATORS } from "../../lib/indicatorModel";
import { indicatorPlots } from "../../lib/plots";
import type { Candle, ChartConfig, PriceAlert } from "../../lib/types";
import { LWC_CREDIT, captionFor, captureFileName, captureTime } from "./chart/caption";
import { barAtOrBefore, barCloseTime, barProgress, formatCountdown, intervalToReach, rangeStart } from "./chart/time";
import { barPath, downsample, mergeCandles, replayStats, runBar } from "./replay/engine";
import * as rewind from "./replay/store";
import {
  DEFAULT_SYNC,
  GRID_CHOICES,
  cellsFor,
  duplicateLayout,
  gridCount,
  linkedCells,
  makeLayout,
  noLinks,
  propagateLinks,
  removeLayout,
  restoreLayouts,
  syncSummary,
  uniqueName,
  type LayoutsState,
  type LinkGroup,
} from "./layouts/model";

// Everything that could evaluate or deliver an alert, or carry live market data, is a spy: a Rewind
// session must never reach any of them. History comes from a fake REST endpoint.
const spies = vi.hoisted(() => ({
  fetchKlines: vi.fn(),
  useTickerStream: vi.fn(),
  useKlineStream: vi.fn(),
  subscribeStream: vi.fn(),
  subscribeChannel: vi.fn(),
  createServerAlert: vi.fn(),
  startEventFeed: vi.fn(),
}));
vi.mock("../../lib/api", () => ({ fetchKlines: spies.fetchKlines }));
vi.mock("../../hooks/useMarketSocket", () => ({
  useTickerStream: spies.useTickerStream,
  useKlineStream: spies.useKlineStream,
  subscribeStream: spies.subscribeStream,
  subscribeChannel: spies.subscribeChannel,
  useSocketStatus: vi.fn(),
  onSocketOpen: vi.fn(),
  useDepthStream: vi.fn(),
  useTradeStream: vi.fn(),
  isChannelError: () => false,
}));
vi.mock("../server-alerts/store", () => ({ createServerAlert: spies.createServerAlert, startEventFeed: spies.startEventFeed }));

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
  const symbolSync = { ...DEFAULT_SYNC, symbol: true };

  it("spreads a linked cell's symbol to its group only", () => {
    const prev = [cfg("BTCUSDT"), cfg("ETHUSDT"), cfg("SOLUSDT"), cfg("BNBUSDT")];
    const next = prev.map((c, i) => (i === 0 ? { ...c, symbol: "XRPUSDT" } : c));
    const out = propagateLinks(prev, next, links(1, 1, null, 2), symbolSync, 4, 0);
    expect(out?.map((c) => c.symbol)).toEqual(["XRPUSDT", "XRPUSDT", "SOLUSDT", "BNBUSDT"]);
    // New layouts share crosshair and range only, so linked charts keep their own symbols.
    expect(propagateLinks(prev, next, links(1, 1, null, 2), DEFAULT_SYNC, 4, 0)).toBeNull();
  });

  it("ignores interval changes unless interval sync is on, and cells past the grid", () => {
    const prev = [cfg("BTCUSDT"), cfg("ETHUSDT"), cfg("SOLUSDT")];
    const next = [cfg("BTCUSDT", "4h"), cfg("ETHUSDT"), cfg("SOLUSDT")];
    expect(propagateLinks(prev, next, links(1, 1, 1), symbolSync, 3, 0)).toBeNull();
    const out = propagateLinks(prev, next, links(1, 1, 1), { ...DEFAULT_SYNC, interval: true }, 2, 0);
    expect(out?.map((c) => c.interval)).toEqual(["4h", "4h", "1h"]);
  });

  it("lets the focused cell win when two cells of a group change", () => {
    const prev = [cfg("BTCUSDT"), cfg("ETHUSDT")];
    const next = [cfg("SOLUSDT"), cfg("XRPUSDT")];
    expect(propagateLinks(prev, next, links(3, 3), symbolSync, 2, 1)?.map((c) => c.symbol)).toEqual(["XRPUSDT", "XRPUSDT"]);
  });

  it("finds linked cells", () => {
    expect(linkedCells(links(1, null, 1, 1), 0, 3)).toEqual([2]);
    expect(linkedCells(links(null, 1), 0, 2)).toEqual([]);
  });

  it("creates, duplicates and removes layouts", () => {
    const a = makeLayout("Default", "2", [cfg("BTCUSDT"), cfg("ETHUSDT")], 1);
    let s: LayoutsState = { activeId: a.id, items: [a], countdown: true, autosave: true, sort: "recent" };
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

// --- Rewind integrity --------------------------------------------------------------------

const HOUR = 3600;
const T0 = Date.UTC(2020, 0, 1) / 1000;
/** Hourly bars climbing from 100 by 1 per bar, long closed. */
const climb = (n: number): Candle[] => Array.from({ length: n }, (_, i) => bar(T0 + i * HOUR, 100 + i, 101 + i, 99.5 + i, 100.5 + i));

describe("rewind feed isolation (a)", () => {
  const history = climb(10);
  const replayed = climb(5);
  const line = { id: "pos", price: 104, label: "Long 1 +3.00", color: "x" };
  const alert: PriceAlert = { id: "a1", symbol: "BTCUSDT", price: 120, direction: "above", createdAt: 0 };

  it("keeps live klines, order lines and alerts off a cell showing replayed candles", () => {
    const feed = new ChartFeed();
    feed.setHistory(history.slice());
    feed.setOverride(replayed);
    const screen = feed.shown().slice();
    const legend = feed.legendBar();

    // The forming bar updates, then a new bar opens: neither reaches the screen.
    expect(feed.pushLive({ ...history[9], close: 999 })).toBeNull();
    expect(feed.pushLive(bar(T0 + 10 * HOUR, 110, 112, 109, 111))).toBeNull();
    expect(feed.shown()).toEqual(screen);
    expect(feed.legendBar()).toEqual(legend);
    expect(feed.legendBar()?.close).toBe(104.5);
    expect(feed.liveLines([line])).toEqual([]);
    expect(feed.liveAlerts([alert])).toEqual([]);

    // The history kept up underneath, so leaving the rewind shows the live series at once.
    expect(feed.history.at(-1)?.time).toBe(T0 + 10 * HOUR);
    expect(feed.history[9].close).toBe(999);
    feed.setOverride(null);
    expect(feed.shown().at(-1)?.close).toBe(111);
    expect(feed.liveLines([line])).toEqual([line]);
    expect(feed.liveAlerts([alert])).toEqual([alert]);
    expect(feed.pushLive(bar(T0 + 10 * HOUR, 110, 113, 109, 112))).toEqual({ bar: expect.objectContaining({ close: 112 }), replace: true });
  });

  it("gives a rewound cell no live lines, alerts or order actions in the page", () => {
    const s = { cell: 1, symbol: "BTCUSDT", phase: "active" } as rewind.ReplaySession;
    expect(rewind.rewindOwnsCell(s, 1, "BTCUSDT")).toBe(true);
    expect(rewind.rewindOwnsCell({ ...s, phase: "loading" }, 1, "BTCUSDT")).toBe(true);
    expect(rewind.rewindOwnsCell(s, 0, "BTCUSDT")).toBe(false); // other cells stay live
    expect(rewind.rewindOwnsCell(s, 1, "ETHUSDT")).toBe(false);
    expect(rewind.rewindOwnsCell({ ...s, phase: "selecting" }, 1, "BTCUSDT")).toBe(false); // still showing live candles
    expect(rewind.rewindOwnsCell(null, 1, "BTCUSDT")).toBe(false);
    const page = readFileSync(new URL("../../app/page.tsx", import.meta.url), "utf8");
    expect(page).toMatch(/orderLines=\{rewound \? NO_LINES/);
    expect(page).toMatch(/alerts=\{rewound \? NO_ALERTS/);
    expect(page).toMatch(/onOrderLineCancel=\{rewound \? ignoreLineEdit/);
  });
});

describe("chart overlays over replayed candles (b)", () => {
  it("never shows the load error or spinner over replayed candles, and retries the history on exit", () => {
    const feed = new ChartFeed();
    feed.historyFailed = true; // "Binance timed out" while the rewind took over
    feed.setOverride(climb(3));
    expect(feed.overlay({ loading: false, error: "Binance timed out" })).toBeNull();
    expect(feed.overlay({ loading: true, error: null })).toBeNull();
    expect(feed.setOverride(null)).toEqual({ reloadHistory: true });
    expect(feed.overlay({ loading: false, error: "Binance timed out" })).toEqual({ kind: "error" });
  });

  it("refetches an empty history on exit, and not a loaded one", () => {
    const empty = new ChartFeed();
    empty.setOverride(climb(3));
    expect(empty.setOverride(null).reloadHistory).toBe(true);

    const loaded = new ChartFeed();
    loaded.setHistory(climb(10));
    loaded.setOverride(climb(3));
    expect(loaded.setOverride(climb(4)).reloadHistory).toBe(false); // still rewound
    expect(loaded.setOverride(null).reloadHistory).toBe(false);
    expect(new ChartFeed().setOverride(null).reloadHistory).toBe(false); // nothing was overridden
  });

  it("shows a live load error or spinner normally", () => {
    const feed = new ChartFeed();
    expect(feed.overlay({ loading: true, error: null })).toEqual({ kind: "loading" });
    expect(feed.overlay({ loading: false, error: "down" })).toEqual({ kind: "error" });
    expect(feed.overlay({ loading: false, error: null })).toBeNull();
  });
});

describe("indicators on revealed bars only (c)", () => {
  // A deterministic wavy series so SMA, EMA and RSI all move.
  const bars = Array.from({ length: 300 }, (_, i) => {
    const c = 100 + 10 * Math.sin(i / 7) + i * 0.05;
    return bar(T0 + i * HOUR, c - 0.4, c + 1, c - 1, c);
  });

  // Past the longest warm-up (EMA 50), so every plot has a value at the cursor.
  it.each([60, 150, 299])("matches the full-series value at cursor %i", (cursor) => {
    const full = indicatorPlots(bars, DEFAULT_INDICATORS);
    const revealed = indicatorPlots(bars.slice(0, cursor + 1), DEFAULT_INDICATORS);
    expect(revealed.map((p) => p.id)).toEqual(full.map((p) => p.id));
    for (const [i, p] of revealed.entries()) {
      expect(p.values).toHaveLength(cursor + 1);
      expect(p.values[cursor]).not.toBeNull();
      expect(p.values[cursor]).toBeCloseTo(full[i].values[cursor] as number, 9);
    }
  });
});

describe("rewind never reaches the alert evaluators (d)", () => {
  const all = climb(120);
  let notification: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    notification = vi.fn();
    vi.stubGlobal("Notification", Object.assign(notification, { permission: "granted", requestPermission: vi.fn() }));
    spies.fetchKlines.mockImplementation(async (_sym: string, _iv: string, o: { endTime?: number; startTime?: number; limit: number }) =>
      o.endTime != null ? all.filter((b) => b.time <= o.endTime!).slice(-o.limit) : all.filter((b) => b.time >= (o.startTime ?? 0)).slice(0, o.limit),
    );
  });
  afterEach(() => {
    rewind.endReplay();
    vi.unstubAllGlobals();
  });

  it("replays through an alert level with no ticker, notification or server alert call", async () => {
    const fills: unknown[] = [];
    rewind.setReplayNotifier((e) => fills.push(e));
    rewind.armReplay(0, "BTCUSDT", "1h");
    await rewind.startReplayAt(T0 + 20 * HOUR);
    const s = rewind.getReplay()!;
    expect(s.phase).toBe("active");
    expect(s.bars[s.cursor].close).toBe(120.5);
    // Close climbs from 120.5 past a 150 alert level up to 219.5.
    for (let i = 0; i < 130; i++) rewind.step(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(rewind.getReplay()!.bars[rewind.getReplay()!.cursor].close).toBe(219.5);

    expect(spies.useTickerStream).not.toHaveBeenCalled();
    expect(spies.useKlineStream).not.toHaveBeenCalled();
    expect(spies.subscribeStream).not.toHaveBeenCalled();
    expect(spies.subscribeChannel).not.toHaveBeenCalled();
    expect(spies.createServerAlert).not.toHaveBeenCalled();
    expect(spies.startEventFeed).not.toHaveBeenCalled();
    expect(notification).not.toHaveBeenCalled();
    expect(fills).toEqual([]); // no replay orders, so no fills either
    // Only historical REST pages were read (each bounded by a start or end time).
    for (const [, , o] of spies.fetchKlines.mock.calls) expect(o.endTime ?? o.startTime).toBeTypeOf("number");
  });

  it("does not import the alert or live-feed modules at all", () => {
    const src = ["./replay/store.ts", "./replay/engine.ts", "./replay/plugin.ts"].map((p) => readFileSync(new URL(p, import.meta.url), "utf8")).join("\n");
    expect(src).not.toMatch(/useAlerts|useMarketSocket|server-alerts|Notification/);
  });

  it("shows the results card on exit even with no trades", async () => {
    rewind.armReplay(0, "BTCUSDT", "1h");
    await rewind.startReplayAt(T0 + 20 * HOUR);
    for (let i = 0; i < 10; i++) rewind.step(1);
    const out = rewind.exitOutcome(rewind.endReplay());
    expect(out && "summary" in out).toBe(true);
    const r = out && "summary" in out ? out.summary : null;
    expect(r?.stats.trades).toBe(0);
    expect(r?.stats.bars).toBe(10);
    expect(r?.stats.buyHoldPct).toBeCloseTo(((130.5 - 120.5) / 120.5) * 100);
    expect(rewind.exitOutcome(null, "The chart switched to ETHUSDT.")).toEqual({ note: "The chart switched to ETHUSDT. No bars were played." });
    expect(rewind.exitOutcome(null)).toBeNull();
  });

  it("labels a rewound cell with the cursor time in UTC", async () => {
    rewind.armReplay(0, "BTCUSDT", "1h");
    await rewind.startReplayAt(T0 + 20 * HOUR);
    expect(rewind.rewindBadgeText(rewind.getReplay()!)).toBe("Rewind · 01 Jan 20, 20:00 UTC");
    expect(rewind.rewindBadgeText({ ...rewind.getReplay()!, phase: "loading" })).toBe("Rewind · loading");
    expect(rewind.rewindBadgeText({ ...rewind.getReplay()!, phase: "selecting" })).toBeNull();
  });
});

describe("grids are open to everyone (e)", () => {
  it("offers the 8 grid, which renders 8 cells, with no plan lock", () => {
    const eight = GRID_CHOICES.find((g) => g.value === "8");
    expect(eight?.count).toBe(8);
    expect(GRID_CHOICES.map((g) => g.value)).toEqual(["1", "2", "2r", "3", "4", "6", "8"]);
    const charts = Array.from({ length: 8 }, (_, i) => cfg(`C${i}USDT`));
    expect(cellsFor("8", charts)).toHaveLength(8);
    expect(cellsFor("6", charts)).toHaveLength(6);
    expect(gridCount("8")).toBe(8);
    const menu = readFileSync(new URL("./layouts/LayoutsMenu.tsx", import.meta.url), "utf8");
    expect(menu).not.toMatch(/LockBadge|useEntitlement|overLimit|disabled=\{grid\.layout/);
    const page = readFileSync(new URL("../../app/page.tsx", import.meta.url), "utf8");
    expect(page).toMatch(/cellsFor\(layout, charts\)\.map/);
  });

  it("describes what a link group shares", () => {
    expect(syncSummary(DEFAULT_SYNC)).toBe("Shares crosshair, visible range");
    expect(syncSummary({ symbol: false, interval: false, crosshair: false, time: false, align: false })).toBe("Shares nothing yet");
  });
});

describe("countdown tag", () => {
  it("counts down the forming bar with a direction glyph and the elapsed share", () => {
    const open = 1_800_000_000 - (1_800_000_000 % HOUR);
    const p = barProgress(bar(open, 10, 11, 9, 10.5), "1h", open + 15 * 60);
    expect(p).toEqual({ left: 45 * 60, elapsed: 0.25, text: "▲ 45:00" });
    expect(barProgress(bar(open, 10, 11, 9, 9.5), "1h", open + 59 * 60 + 58)?.text).toBe("▼ 00:02");
    expect(barProgress(bar(open, 10, 11, 9, 9.5), "1h", open + HOUR + 3)?.left).toBe(0); // grace period
  });

  it("shows nothing over historical (rewound) or stalled candles", () => {
    expect(barProgress(bar(T0, 1, 1, 1, 1), "1h", T0 + 10 * HOUR)).toBeNull();
    expect(barProgress(undefined, "1h", T0)).toBeNull();
  });
});

describe("capture footer", () => {
  it("carries the wordmark text, legend, a UTC time and the chart library credit", () => {
    const cap = captionFor("BTCUSDT", "1h", [bar(T0, 100, 110, 95, 105)], Date.UTC(2026, 10, 22, 14, 5, 9));
    expect(cap.title).toMatch(/^BTCUSDT · /);
    expect(cap.legend).toContain("O 100.000");
    expect(cap.legend).toContain("C 105.000");
    expect(cap.legend).toContain("+5.00%");
    expect(cap.when).toBe("2026-11-22 14:05:09 UTC");
    expect(cap.credit).toBe(LWC_CREDIT);
    expect(LWC_CREDIT).toBe("Charts by TradingView Lightweight Charts");
    expect(captionFor("X", "1h", [], 0).legend).toBe("");
  });

  it("names files SYMBOL_INTERVAL_YYYY-MM-DD_HH-mm-ss in UTC", () => {
    expect(captureTime(Date.UTC(2026, 0, 2, 3, 4, 5))).toBe("2026-01-02 03:04:05 UTC");
    expect(captureFileName("BTCUSDT_1h", Date.UTC(2026, 0, 2, 3, 4, 5))).toBe("BTCUSDT_1h_2026-01-02_03-04-05");
  });
});
