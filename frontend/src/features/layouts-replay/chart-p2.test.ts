import { describe, expect, it, vi } from "vitest";
import type { Candle } from "../../lib/types";
import { captureFileName, layoutCapturePrefix } from "./chart/caption";
import { barsToCsv, visibleBars } from "./chart/csv";
import { formatGoTo, hasTimeOfDay, intervalForSpan, parseGoTo, parseRange, timeStep } from "./chart/goto";
import { isCapturing, onCapture, withoutTransients } from "./chart/screenshot";
import { RANGE_INTERVAL, barOpenAt, centeredRange, rangeInterval, rangeTip } from "./chart/time";
import { MAX_VIEWS, popView, pushView, recordView, viewDepth, viewKey, type ViewEntry } from "./chart/viewHistory";

const NOW = Date.UTC(2026, 10, 22, 14, 5, 9) / 1000; // Sun 22 Nov 2026 14:05:09 UTC
const bar = (time: number, close = 1): Candle => ({ time, open: close, high: close, low: close, close, volume: 2 });

describe("range buttons keep the chart's timeframe when it fits", () => {
  it("keeps 1m on 1D and 1h on 1M, but switches when bars would be too many or too few", () => {
    expect(rangeInterval("1D", "1m", NOW)).toBe("1m"); // 1440 bars
    expect(rangeInterval("1M", "1h", NOW)).toBe("1h");
    expect(rangeInterval("1Y", "1m", NOW)).toBe(RANGE_INTERVAL["1Y"]); // far too many
    expect(rangeInterval("1D", "1d", NOW)).toBe(RANGE_INTERVAL["1D"]); // one bar
    expect(rangeInterval("All", "1h", NOW)).toBe("1w");
    expect(rangeInterval("All", "1M", NOW)).toBe("1M");
  });

  it("says in the tooltip whether the timeframe changes", () => {
    expect(rangeTip("1M", "1h", NOW)).toBe("1 month · stays on 1H bars");
    expect(rangeTip("5Y", "1m", NOW)).toMatch(/^5 years · switches to .+ bars$/);
  });
});

describe("bar opens and centering", () => {
  it("snaps a time to the open of its bar", () => {
    expect(barOpenAt(NOW, "1h")).toBe(Date.UTC(2026, 10, 22, 14) / 1000);
    expect(barOpenAt(NOW, "15m")).toBe(Date.UTC(2026, 10, 22, 14) / 1000);
    expect(barOpenAt(NOW, "1d")).toBe(Date.UTC(2026, 10, 22) / 1000);
    expect(barOpenAt(NOW, "1w")).toBe(Date.UTC(2026, 10, 16) / 1000); // the Monday before
    expect(new Date(barOpenAt(NOW, "1w") * 1000).getUTCDay()).toBe(1);
    expect(barOpenAt(NOW, "1M")).toBe(Date.UTC(2026, 10, 1) / 1000);
  });

  it("centers a range of the same width on a bar", () => {
    expect(centeredRange({ from: 10, to: 30 }, 100)).toEqual({ from: 90, to: 110 });
  });
});

describe("free-text go to", () => {
  const at = (text: string) => {
    const r = parseGoTo(text, NOW);
    return r.ok ? r.time : r.error;
  };

  it("reads dates and times in UTC", () => {
    expect(at("2024-03-12")).toBe(Date.UTC(2024, 2, 12) / 1000);
    expect(at("2024-03-12 14:05")).toBe(Date.UTC(2024, 2, 12, 14, 5) / 1000);
    expect(at("2024/3/12T09:30:15")).toBe(Date.UTC(2024, 2, 12, 9, 30, 15) / 1000);
    expect(at(" 2024-03-12   14:05 UTC ")).toBe(Date.UTC(2024, 2, 12, 14, 5) / 1000);
    expect(at("12 Mar 2024 14:05")).toBe(Date.UTC(2024, 2, 12, 14, 5) / 1000);
  });

  it("reads offsets back from now", () => {
    expect(at("-3d")).toBe(NOW - 3 * 86_400);
    expect(at("-12h")).toBe(NOW - 12 * 3600);
    expect(at("-90m")).toBe(NOW - 90 * 60);
    expect(at("- 2 weeks")).toBe(NOW - 14 * 86_400);
    expect(at("3 days ago")).toBe(NOW - 3 * 86_400);
    expect(at("-6mo")).toBe(Date.UTC(2026, 4, 22, 14, 5, 9) / 1000);
    expect(at("-6M")).toBe(Date.UTC(2026, 4, 22, 14, 5, 9) / 1000);
    expect(at("-1y")).toBe(Date.UTC(2025, 10, 22, 14, 5, 9) / 1000);
    expect(at("yesterday")).toBe(Date.UTC(2026, 10, 21) / 1000);
    expect(at("now")).toBe(NOW);
  });

  it("explains what it cannot use", () => {
    expect(at("")).toMatch(/Type a date/);
    expect(at("2027-01-01")).toMatch(/future/);
    expect(at("2024-02-31")).toMatch(/does not exist/);
    expect(at("2024-13-01")).toMatch(/does not exist/);
    expect(at("-3q")).toMatch(/Unknown unit/);
    expect(at("-1.5mo")).toMatch(/whole numbers/);
    expect(at("soon")).toMatch(/Could not read/);
  });

  it("formats a target snapped to the bar it lands in", () => {
    expect(formatGoTo(NOW, "1h")).toBe("2026-11-22 14:00");
    expect(formatGoTo(NOW, "5m")).toBe("2026-11-22 14:05");
    expect(formatGoTo(NOW, "1d")).toBe("2026-11-22");
    expect(timeStep("1m")).toBe(60);
    expect(timeStep("4h")).toBe(3600);
  });

  it("reads a from–to range and picks bars that fit it", () => {
    const r = parseRange("2026-11-01", "", NOW);
    expect(r.ok && r.from).toBe(Date.UTC(2026, 10, 1) / 1000);
    expect(r.ok && r.to).toBe(NOW);
    expect(parseRange("-1d", "-2d", NOW)).toEqual({ ok: false, error: "“To” has to come after “From”." });
    expect(parseRange("nope", "", NOW).ok).toBe(false);
    // Three weeks fit 1h bars (504), so the chart keeps them.
    expect(intervalForSpan("1h", NOW - 21 * 86_400, NOW, NOW, 5000)).toBe("1h");
    // A year on 1m is too many bars: the finest timeframe that fits.
    const iv = intervalForSpan("1m", NOW - 365 * 86_400, NOW, NOW, 5000);
    expect(["4h", "6h", "8h", "12h"]).toContain(iv);
  });
});

describe("view undo", () => {
  it("skips repeats and keeps the newest views", () => {
    const v: ViewEntry = { interval: "1h", from: 1, to: 2 };
    expect(pushView([v], { ...v })).toHaveLength(1);
    let s: ViewEntry[] = [v];
    for (let i = 0; i < MAX_VIEWS + 5; i++) s = pushView(s, { interval: "1h", from: i + 10, to: i + 20 });
    expect(s).toHaveLength(MAX_VIEWS);
    expect(s.at(-1)?.from).toBe(MAX_VIEWS + 14);
  });

  it("pops the newest view per chart and symbol", () => {
    const k = viewKey(0, "BTCUSDT");
    recordView(k, { interval: "1h", from: 100, to: 200 });
    recordView(k, { interval: "4h", from: 50, to: 400 });
    recordView(k, { interval: "4h", from: 5, to: 5 }); // empty span: ignored
    recordView(viewKey(1, "BTCUSDT"), { interval: "1d", from: 1, to: 9 });
    expect(viewDepth(k)).toBe(2);
    expect(popView(k)).toEqual({ interval: "4h", from: 50, to: 400 });
    expect(popView(k)?.interval).toBe("1h");
    expect(popView(k)).toBeNull();
    expect(viewDepth(viewKey(1, "BTCUSDT"))).toBe(1);
  });
});

describe("CSV export of the bars on screen", () => {
  const bars = [bar(1_700_000_000, 1), bar(1_700_003_600, 2.5), bar(1_700_007_200, 0.000012345), bar(1_700_010_800, 4)];

  it("takes the bars inside the visible logical range", () => {
    expect(visibleBars(bars, { from: 0.8, to: 2.2 }).map((b) => b.close)).toEqual([2.5, 0.000012345]);
    expect(visibleBars(bars, { from: -5, to: 50 })).toHaveLength(4);
    expect(visibleBars(bars, { from: 10, to: 20 })).toEqual([]);
    expect(visibleBars(bars, null)).toEqual([]);
  });

  it("writes UTC times and plain numbers", () => {
    const csv = barsToCsv(bars.slice(1, 3));
    expect(csv.split("\r\n")).toEqual(["time_utc,open,high,low,close,volume", "2023-11-14T23:13:20Z,2.5,2.5,2.5,2.5,2", "2023-11-15T00:13:20Z,0.000012345,0.000012345,0.000012345,0.000012345,2", ""]);
  });
});

describe("capture names and transient layers", () => {
  it("names files to the second and layout captures after the layout", () => {
    expect(captureFileName("BTCUSDT_1h", NOW * 1000)).toBe("BTCUSDT_1h_2026-11-22_14-05-09");
    expect(captureFileName(layoutCapturePrefix("Swing / 4h"), NOW * 1000)).toBe("Swing_4h_layout_2026-11-22_14-05-09");
    expect(layoutCapturePrefix(null)).toBe("Depthwise_layout");
    expect(captureFileName("///", NOW * 1000)).toBe("Depthwise_2026-11-22_14-05-09");
  });

  it("hides transient layers for exactly the duration of a capture", () => {
    const seen: boolean[] = [];
    const off = onCapture((on) => seen.push(on));
    const during = withoutTransients(() => isCapturing());
    expect(during).toBe(true);
    expect(isCapturing()).toBe(false);
    expect(seen).toEqual([true, false]);
    // Restored even when the capture throws.
    expect(() =>
      withoutTransients(() => {
        throw new Error("no canvas");
      }),
    ).toThrow("no canvas");
    expect(isCapturing()).toBe(false);
    off();
    const spy = vi.fn();
    withoutTransients(spy);
    expect(seen).toHaveLength(4);
  });
});

describe("hasTimeOfDay (Go to offers a time only for intraday bars)", () => {
  it("is true below a day and false for daily and longer bars", () => {
    for (const i of ["1m", "15m", "1h", "4h", "12h"] as const) expect(hasTimeOfDay(i), i).toBe(true);
    for (const i of ["1d", "3d", "1w", "1M"] as const) expect(hasTimeOfDay(i), i).toBe(false);
  });
});
