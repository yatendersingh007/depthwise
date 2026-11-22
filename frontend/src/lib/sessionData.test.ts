import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchHistory } from "./api";
import { CALENDARS, rewindBars } from "./calendar";
import * as ta from "./indicators";
import { computeInstance, indicatorPlots } from "./plots";
import type { Candle } from "./types";

// data-step-3: the VWAP session reset and the history loader follow the market's calendar.

const HOUR = 3600;
const bar = (time: number, close: number, volume = 1): Candle => ({ time, open: close, high: close, low: close, close, volume });

describe("session VWAP", () => {
  it("resets at 00:00 UTC for crypto, as before", () => {
    const sun = Date.parse("2026-11-22T22:00:00Z") / 1000;
    const c = [bar(sun, 10), bar(sun + HOUR, 20), bar(sun + 2 * HOUR, 40)]; // the third bar is Monday 00:00 UTC
    expect(ta.vwap(c)).toEqual([10, 15, 40]);
    expect(computeInstance(c, { type: "vwap", params: {} }).outputs[0].values).toEqual([10, 15, 40]);
  });

  it("resets at each session open on the market's calendar instead", () => {
    // FX: the Tuesday trading day opens Monday 17:00 New York (22:00 UTC), not at 00:00 UTC.
    const mon21 = Date.parse("2026-11-23T21:00:00Z") / 1000;
    const c = [bar(mon21, 10), bar(mon21 + HOUR, 20), bar(mon21 + 2 * HOUR, 40), bar(mon21 + 3 * HOUR, 60)];
    const fx = computeInstance(c, { type: "vwap", params: {} }, "FX").outputs[0].values;
    expect(fx).toEqual([10, 20, 30, 40]);
    const crypto = computeInstance(c, { type: "vwap", params: {} }).outputs[0].values;
    expect(crypto).toEqual([10, 15, 23.333333333333332, 60]);
    // The chart path passes the calendar through and caches per calendar.
    const plot = indicatorPlots(c, [{ id: "v", type: "vwap", params: {}, color: "var(--accent)", visible: true }] as never, "1h", "FX");
    expect(plot[0].values).toEqual([10, 20, 30, 40]);
  });
});

describe("fetchHistory on a session market", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sizes its 5000-bar windows by session bars, not clock time", async () => {
    const oldest = Date.parse("2026-11-20T09:45:00Z") / 1000; // Fri 15:15 IST
    const first = Date.parse("2020-01-01T03:45:00Z") / 1000;
    const requests: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input);
        requests.push(url);
        const start = url.searchParams.get("startTime");
        if (start === "0") return new Response(JSON.stringify([bar(first, 1)]));
        if (start == null) return new Response(JSON.stringify([bar(oldest, 1)]));
        return new Response(JSON.stringify([]));
      }),
    );
    const out = await fetchHistory("NSE:INFY", "1h", 8000);
    expect(out.complete).toBe(false);
    const windows = requests
      .filter((u) => u.searchParams.get("startTime") && u.searchParams.get("startTime") !== "0")
      .map((u) => ({ start: Number(u.searchParams.get("startTime")) / 1000, end: Number(u.searchParams.get("endTime")) / 1000 }))
      .sort((a, b) => b.end - a.end);
    expect(windows).toHaveLength(2);
    const cal = CALENDARS.XNSE;
    // The newest window holds 5000 session hours, which is far more than 5000 clock hours back.
    expect(windows[0].end).toBe(oldest - 1);
    expect(windows[0].start).toBe(Math.floor(rewindBars(cal, oldest * 1000, 5000, HOUR * 1000) / 1000));
    expect(oldest - windows[0].start).toBeGreaterThan(5000 * HOUR * 3);
    // The second window ends where the first starts and stops at the 7999-bar bound.
    expect(windows[1].end).toBe(windows[0].start - 1);
    expect(windows[1].start).toBe(Math.floor(rewindBars(cal, oldest * 1000, 7999, HOUR * 1000) / 1000));
  });
});
