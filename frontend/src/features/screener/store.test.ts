import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { utcClock } from "@/lib/markets";
import { DEFAULT_STATE, definitionOf, PRESETS, setColumns, type Draft, type Screen, type ScreenerState } from "./screens";
import {
  _getScreensForTests,
  _resetScreensForTests,
  agoText,
  coverageOf,
  coveragePending,
  createScreenerPoller,
  deleteScreen,
  dismissDeleted,
  draftFromSearch,
  freshnessOf,
  getScreenerQuery,
  MAX_RETRY_MS,
  neededTimeframes,
  openLinkedDraft,
  pendingForConditions,
  POLL_MS,
  screenerPath,
  searchWithDraft,
  selectScreen,
  SERVER_REFRESH_MS,
  setScreenerQuery,
  STALE_AFTER_MS,
  redoScreens,
  retryDelay,
  undoDelete,
  undoScreens,
  UNDO_DELETE_MS,
  updateScreens,
  WARMING_RETRY_MS,
  WARMUP_POLL_MS,
} from "./store";
import type { ScreenerSnapshot } from "./types";

const snapshot = (updatedAt: number): ScreenerSnapshot => ({
  updatedAt,
  tickersAt: updatedAt,
  coverage: { symbols: 1, ready1h: 1, ready4h: 1 },
  budget: { perMinute: 1000, used: 0, pausedUntil: null },
  error: null,
  rows: [],
});

/** Flushes the microtasks of a settled fetch. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("screener poller backoff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it("retries back off 30 s → 60 s → 120 s → 240 s → 5 min and reset on success", async () => {
    let fail = true;
    const calls: number[] = [];
    const fetchSnapshot = vi.fn(async () => {
      calls.push(Date.now());
      if (fail) throw new TypeError("network down");
      return snapshot(Date.now());
    });
    const poller = createScreenerPoller({ fetchSnapshot, isHidden: () => false, now: () => Date.now() });
    const release = poller.acquire();
    await settle();
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(poller.get().failures).toBe(1);

    const gaps = [30_000, 60_000, 120_000, 240_000, 300_000, 300_000];
    for (const gap of gaps) {
      expect(poller.get().nextAt).toBe(Date.now() + gap);
      await vi.advanceTimersByTimeAsync(gap - 1);
      const before = fetchSnapshot.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchSnapshot.mock.calls.length).toBe(before + 1);
    }
    expect(poller.get().failures).toBe(gaps.length + 1);

    // A success resets the count and goes back to the normal interval.
    fail = false;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(poller.get()).toMatchObject({ status: "ready", failures: 0, error: null });
    expect(poller.get().nextAt).toBe(Date.now() + POLL_MS);

    // The next failure starts the ladder again at 30 s.
    fail = true;
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(poller.get().failures).toBe(1);
    expect(poller.get().nextAt).toBe(Date.now() + 30_000);
    release();
    expect(poller.get().nextAt).toBeNull();
  });

  it("keeps the last good data through errors", async () => {
    let fail = false;
    const poller = createScreenerPoller({
      fetchSnapshot: async () => {
        if (fail) throw new ApiError(502, "Upstream timed out");
        return snapshot(Date.now());
      },
      isHidden: () => false,
      now: () => Date.now(),
    });
    const release = poller.acquire();
    await settle();
    const good = poller.get().data;
    expect(good).not.toBeNull();
    fail = true;
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(poller.get()).toMatchObject({ status: "ready", data: good, error: "Upstream timed out", failures: 1 });
    release();
  });

  it("retries fast while the server is warming up and nothing is on screen", async () => {
    const poller = createScreenerPoller({
      fetchSnapshot: async () => {
        throw new ApiError(503, "Warming up");
      },
      isHidden: () => false,
      now: () => Date.now(),
    });
    const release = poller.acquire();
    await settle();
    expect(poller.get().status).toBe("warming");
    expect(poller.get().nextAt).toBe(Date.now() + WARMING_RETRY_MS);
    release();
  });

  it("retryDelay caps at 5 minutes", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(retryDelay)).toEqual([POLL_MS, 30_000, 60_000, 120_000, 240_000, MAX_RETRY_MS, MAX_RETRY_MS, MAX_RETRY_MS]);
  });
});

describe("freshness badge", () => {
  const now = 10_000_000;
  it("is fresh up to STALE_AFTER_MS, then Stale", () => {
    expect(freshnessOf({ data: snapshot(now - 4_000), error: null, nextAt: null }, now)).toEqual({ kind: "fresh", ageSec: 4 });
    expect(freshnessOf({ data: snapshot(now - STALE_AFTER_MS), error: null, nextAt: null }, now).kind).toBe("fresh");
    expect(freshnessOf({ data: snapshot(now - STALE_AFTER_MS - 1_000), error: null, nextAt: null }, now)).toEqual({ kind: "stale", ageSec: 91 });
  });

  it("stays fresh through a normal poll cycle that lands just after the server's refresh", () => {
    // Server refreshed at t=0; the client fetched at 29.9 s (got updatedAt=0) and its next fetch ends at ~60.5 s.
    expect(freshnessOf({ data: snapshot(now - 60_500), error: null, nextAt: null }, now).kind).toBe("fresh");
    expect(freshnessOf({ data: snapshot(now - (SERVER_REFRESH_MS + POLL_MS + 5_000)), error: null, nextAt: null }, now).kind).toBe("fresh");
  });

  it("reports offline with the retry countdown when the last fetch failed", () => {
    expect(freshnessOf({ data: snapshot(now - 90_000), error: "down", nextAt: now + 45_500 }, now)).toEqual({ kind: "offline", ageSec: 90, retryInSec: 46 });
  });

  it("has nothing to say without data", () => {
    expect(freshnessOf({ data: null, error: null, nextAt: null }, now)).toEqual({ kind: "none" });
  });

  it("shows seconds instead of 'just now'", () => {
    expect(agoText(0)).toBe("0s ago");
    expect(agoText(4)).toBe("4s ago");
    expect(agoText(75)).toBe("1m ago");
    expect(agoText(7_300)).toBe("2h ago");
  });
});

describe("scan edits undo / redo", () => {
  const base: ScreenerState = { saved: [], activeId: PRESETS[0].id, draft: definitionOf(PRESETS[0]), stash: {} };
  beforeEach(() => _resetScreensForTests(base));

  it("undoes and redoes draft edits, and choosing a scan starts a new history", () => {
    const edits: ScreenerState[] = [];
    updateScreens((s) => (edits.push(s), { ...s, draft: { ...s.draft, sort: { key: "rsi1h", dir: "asc" } } }));
    updateScreens((s) => ({ ...s, draft: { ...s.draft, conditions: [{ id: "a", field: "rsi1h", op: "<=", value: 30 }] } }));
    let current: ScreenerState | null = null;
    updateScreens((s) => ((current = s), s));
    expect(current!.draft.conditions).toHaveLength(1);

    expect(undoScreens()).toBe(true);
    updateScreens((s) => ((current = s), s));
    expect(current!.draft.conditions).toHaveLength(0);
    expect(current!.draft.sort).toEqual({ key: "rsi1h", dir: "asc" });

    expect(redoScreens()).toBe(true);
    updateScreens((s) => ((current = s), s));
    expect(current!.draft.conditions).toHaveLength(1);

    updateScreens((s) => ({ ...s, activeId: PRESETS[1].id, draft: definitionOf(PRESETS[1]) }), false);
    expect(undoScreens()).toBe(false);
  });

  it("switching column set is one undoable step", () => {
    updateScreens((s) => ({ ...s, draft: { ...s.draft, columns: setColumns("volatility") } }));
    expect(_getScreensForTests().draft.columns).toEqual(setColumns("volatility"));
    expect(undoScreens()).toBe(true);
    expect(_getScreensForTests().draft.columns).toEqual(setColumns("standard"));
  });

  it("switching scans keeps the edits of the one left behind", () => {
    updateScreens((s) => ({ ...s, draft: { ...s.draft, sort: { key: "price", dir: "asc" } } }));
    selectScreen("preset:gainers");
    expect(_getScreensForTests().activeId).toBe("preset:gainers");
    selectScreen("preset:all");
    expect(_getScreensForTests().draft.sort).toEqual({ key: "price", dir: "asc" });
    selectScreen("unknown");
    expect(_getScreensForTests().activeId).toBe("preset:all");
  });
});

describe("pendingForConditions", () => {
  const cov = { symbols: 516, ready1h: 516, ready4h: 516, ready15m: 516, ready1d: 0 };

  it("names a timeframe the conditions read that is still filling", () => {
    expect(pendingForConditions(cov, ["rsi1d", "quoteVolume"])).toEqual([{ tf: "1D", ready: 0, total: 516 }]);
  });

  it("ignores timeframes the conditions don't use, and finished ones", () => {
    expect(pendingForConditions(cov, ["rsi1h", "changePct"])).toEqual([]);
    expect(pendingForConditions({ ...cov, ready1d: 516 }, ["rsi1d"])).toEqual([]);
    expect(pendingForConditions(undefined, ["rsi1d"])).toEqual([]);
  });
});

describe("delete with undo", () => {
  const mine: Screen = { id: "m1", name: "Mine", conditions: [], sort: { key: "price", dir: "asc" }, columns: setColumns("momentum") };
  beforeEach(() => _resetScreensForTests({ saved: [mine], activeId: "m1", draft: definitionOf(mine), stash: {} }));

  it("deletes at once and brings the scan back on undo", () => {
    expect(deleteScreen("m1")).toBe(true);
    expect(_getScreensForTests().saved).toEqual([]);
    expect(_getScreensForTests().activeId).toBe("preset:all");
    expect(undoDelete()).toBe(true);
    expect(_getScreensForTests().saved).toEqual([mine]);
    expect(_getScreensForTests().activeId).toBe("m1");
    // The toast is gone after an undo; a second undo does nothing.
    expect(undoDelete()).toBe(false);
  });

  it("closes the undo window after the toast's time", () => {
    vi.useFakeTimers();
    try {
      deleteScreen("m1");
      vi.advanceTimersByTime(UNDO_DELETE_MS + 1);
      expect(undoDelete()).toBe(false);
      expect(_getScreensForTests().saved).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("can't be undone once dismissed", () => {
    deleteScreen("m1");
    dismissDeleted();
    expect(undoDelete()).toBe(false);
    expect(_getScreensForTests().saved).toEqual([]);
    expect(deleteScreen("nope")).toBe(false);
  });
});

describe("scan in the URL", () => {
  const momentum: Draft = { conditions: [{ id: "a", field: "rsi1h", op: "<=", value: 30 }], sort: { key: "rsi1h", dir: "asc" }, columns: setColumns("momentum") };

  it("sets its parameters and keeps the others", () => {
    expect(searchWithDraft("?symbol=ETHUSDT", momentum)).toBe("?symbol=ETHUSDT&scan=rsi1h_le_30&scanSort=rsi1h_asc&scanCols=momentum");
    const twice = searchWithDraft(searchWithDraft("?symbol=ETHUSDT", momentum), { ...momentum, sort: { key: "price", dir: "desc" } });
    expect(twice).toBe("?symbol=ETHUSDT&scan=rsi1h_le_30&scanSort=price_desc&scanCols=momentum");
  });

  it("leaves the URL clean for the default scan", () => {
    expect(searchWithDraft("?scan=x&scanSort=y&scanCols=z&symbol=BTCUSDT", definitionOf(PRESETS[0]))).toBe("?symbol=BTCUSDT");
    expect(searchWithDraft("", definitionOf(PRESETS[0]))).toBe("");
  });

  it("a reload or shared link restores conditions, sort and columns", () => {
    const linked = draftFromSearch(searchWithDraft("", momentum))!;
    expect(linked.conditions).toEqual([{ id: "u1", field: "rsi1h", op: "<=", value: 30 }]);
    expect(linked.sort).toEqual(momentum.sort);
    expect(linked.columns).toEqual(momentum.columns);
    expect(draftFromSearch("?symbol=BTCUSDT")).toBeNull();
  });

  it("opens a linked scan on the scan it matches, or as edits on All pairs, stashing open edits", () => {
    const oversold = PRESETS.find((p) => p.id === "preset:oversold")!;
    const start: ScreenerState = { saved: [], activeId: "preset:gainers", draft: { ...definitionOf(PRESETS[1]), sort: { key: "price", dir: "asc" } }, stash: {} };
    const onPreset = openLinkedDraft(start, draftFromSearch(searchWithDraft("", oversold))!);
    expect(onPreset.activeId).toBe("preset:oversold");
    expect(onPreset.stash["preset:gainers"].sort).toEqual({ key: "price", dir: "asc" });
    const custom = openLinkedDraft(start, momentum);
    expect(custom.activeId).toBe("preset:all");
    expect(custom.draft).toEqual(momentum);
    // Already showing exactly that scan (e.g. a reload): nothing changes.
    expect(openLinkedDraft(custom, momentum)).toBe(custom);
  });
});

describe("search text", () => {
  it("lives in the shared store, so it survives switching between the dock and the full view", () => {
    _resetScreensForTests();
    expect(getScreenerQuery()).toBe("");
    setScreenerQuery("eth");
    expect(getScreenerQuery()).toBe("eth");
    _resetScreensForTests();
    expect(getScreenerQuery()).toBe("");
  });
});

describe("timeframes on demand", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it("asks the server for the extra timeframes the scan uses", () => {
    expect(screenerPath([])).toBe("/api/screener");
    expect(screenerPath(["15m", "1d"])).toBe("/api/screener?tf=15m,1d");
    _resetScreensForTests({ ...DEFAULT_STATE, draft: { ...DEFAULT_STATE.draft, conditions: [{ id: "a", field: "rsi15m", op: "<=", value: 30 }] } });
    expect(neededTimeframes()).toEqual(["15m"]);
    _resetScreensForTests();
    expect(neededTimeframes()).toEqual([]);
  });

  it("reports progress per timeframe in use and when it is done", () => {
    const c = { symbols: 100, ready1h: 100, ready4h: 99 };
    expect(coveragePending(c, [])).toBe(false);
    expect(coveragePending(c, ["15m"])).toBe(true);
    expect(coverageOf({ ...c, ready15m: 40 }, ["15m", "1d"])).toEqual([
      { tf: "15m", ready: 40, total: 100 },
      { tf: "1h", ready: 100, total: 100 },
      { tf: "4h", ready: 99, total: 100 },
      { tf: "1D", ready: 0, total: 100 },
    ]);
    expect(coveragePending({ ...c, ready15m: 99, ready1d: 98 }, ["15m", "1d"])).toBe(false);
    expect(coveragePending({ symbols: 0, ready1h: 0, ready4h: 0 }, [])).toBe(false);
  });

  it("polls faster while indicators are still being computed", async () => {
    let warming = true;
    const poller = createScreenerPoller({
      fetchSnapshot: async () => snapshot(Date.now()),
      isHidden: () => false,
      now: () => Date.now(),
      isWarming: () => warming,
    });
    const release = poller.acquire();
    await settle();
    expect(poller.get().nextAt).toBe(Date.now() + WARMUP_POLL_MS);
    warming = false;
    await vi.advanceTimersByTimeAsync(WARMUP_POLL_MS);
    expect(poller.get().nextAt).toBe(Date.now() + POLL_MS);
    release();
  });

  it("refreshIfWatched fetches only while a view is showing the screener", async () => {
    const fetchSnapshot = vi.fn(async () => snapshot(Date.now()));
    const poller = createScreenerPoller({ fetchSnapshot, isHidden: () => false, now: () => Date.now() });
    poller.refreshIfWatched();
    await settle();
    expect(fetchSnapshot).not.toHaveBeenCalled();
    const release = poller.acquire();
    await settle();
    poller.refreshIfWatched();
    await settle();
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
    release();
  });
});

describe("screener offline time (utcClock)", () => {
  it("formats the snapshot time in UTC with a zone label, never the viewer's local 12-hour time", () => {
    expect(utcClock(Date.UTC(2026, 10, 22, 3, 10, 59))).toBe("03:10 UTC");
    expect(utcClock(Date.UTC(2026, 10, 22, 21, 5))).toBe("21:05 UTC");
  });
});
