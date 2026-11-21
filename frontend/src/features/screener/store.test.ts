import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { utcClock } from "@/lib/markets";
import { PRESETS, type ScreenerState } from "./screens";
import {
  _resetScreensForTests,
  agoText,
  createScreenerPoller,
  freshnessOf,
  MAX_RETRY_MS,
  POLL_MS,
  SERVER_REFRESH_MS,
  STALE_AFTER_MS,
  redoScreens,
  retryDelay,
  undoScreens,
  updateScreens,
  WARMING_RETRY_MS,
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
  const base: ScreenerState = { saved: [], activeId: PRESETS[0].id, draft: { conditions: [], sort: PRESETS[0].sort } };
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

    updateScreens((s) => ({ ...s, activeId: PRESETS[1].id, draft: { conditions: PRESETS[1].conditions, sort: PRESETS[1].sort } }), false);
    expect(undoScreens()).toBe(false);
  });
});

describe("screener offline time (utcClock)", () => {
  it("formats the snapshot time in UTC with a zone label, never the viewer's local 12-hour time", () => {
    expect(utcClock(Date.UTC(2026, 10, 22, 3, 10, 59))).toBe("03:10 UTC");
    expect(utcClock(Date.UTC(2026, 10, 22, 21, 5))).toBe("21:05 UTC");
  });
});
