import { describe, expect, it } from "vitest";
import { ago, annualCell, changeText, compactUsd, dayLabel, freshness, fundingText, metricValue, newestYear, nextDelay, periodLabel, refValue, sentimentBand, signedPct } from "./format";
import { isSourceOff, sourceShown } from "./api";
import { ApiError } from "@/lib/api";

describe("number formatting", () => {
  it("compacts dollar amounts", () => {
    expect(compactUsd(3.21e12)).toBe("$3.21T");
    expect(compactUsd(842.4e9)).toBe("$842B");
    expect(compactUsd(12.34e6)).toBe("$12.3M");
    expect(compactUsd(-950e3)).toBe("-$950K");
    expect(compactUsd(12.345)).toBe("$12.35");
    expect(compactUsd(null)).toBe("n/a");
  });

  it("signs percents and funding", () => {
    expect(signedPct(1.234)).toBe("+1.23%");
    expect(signedPct(-0.8)).toBe("−0.80%");
    expect(signedPct(0)).toBe("0.00%");
    expect(fundingText(0.0001)).toBe("+0.0100%");
    expect(fundingText(null)).toBe("n/a");
  });

  it("formats reference values and their changes by unit", () => {
    expect(refValue(1.08234)).toBe("1.0823");
    expect(refValue(151.5)).toBe("151.50");
    expect(refValue(4012.3)).toBe("4,012");
    expect(refValue(4.153, "%")).toBe("4.15%");
    expect(changeText(0.05, 1.2, "%")).toBe("+0.05 pp");
    expect(changeText(-0.031, null, "%")).toBe("−0.03 pp");
    expect(changeText(1, 2.4, "")).toBe("+2.40%");
  });

  it("formats SEC figures", () => {
    expect(metricValue(400e9, "USD")).toBe("$400B");
    expect(metricValue(7.1, "USD/share")).toBe("$7.10");
    expect(metricValue(15.2e9, "shares")).toBe("15.20B shares");
    expect(metricValue(null, "USD")).toBe("n/a");
    expect(periodLabel(2026, "Q1")).toBe("Q1 FY2026");
    expect(periodLabel(2025, "FY")).toBe("FY2025");
  });
});

describe("sentiment bands", () => {
  it("names each band in our own words with non-price tones", () => {
    expect(sentimentBand(10)).toEqual({ label: "Extreme fear", tone: "warn" });
    expect(sentimentBand(50).tone).toBe("neutral");
    expect(sentimentBand(80)).toEqual({ label: "Extreme greed", tone: "info" });
  });
});

describe("freshness", () => {
  const now = Date.UTC(2026, 10, 21, 12, 0);
  it("shows the source's own feed and when we last checked", () => {
    const f = freshness({ feed: "daily_ref", delaySec: 0, asOf: Date.UTC(2026, 10, 20), fetchedAt: now - 5 * 60_000, stale: false }, now);
    expect(f.badge.text).toBe("DAILY REF");
    expect(f.line).toBe("As of 20 Nov 2026 · checked 5m ago");
    const d = freshness({ feed: "delayed", delaySec: 60, asOf: now, fetchedAt: now - 30_000, stale: false }, now);
    expect(d.line).toBe("Updated 30s ago");
  });

  it("labels annual statistics by their year, never as a date", () => {
    const f = freshness({ feed: "annual", delaySec: 0, asOf: Date.UTC(2024, 11, 31), fetchedAt: now - 2 * 3600_000, stale: false }, now);
    expect(f.badge.text).toBe("ANNUAL");
    expect(f.badge.title).toContain("2024");
    expect(f.line).toBe("Annual data, latest year 2024 · checked 2h ago");
  });

  it("shows a cell's year when it lags its column", () => {
    expect(newestYear(["2023", null, "2024", "2022"])).toBe("2024");
    expect(newestYear([null])).toBeNull();
    expect(annualCell(6.4932, "2024", "2024")).toBe("6.5%");
    expect(annualCell(-1.25, "2024", "2024")).toBe("−1.3%");
    expect(annualCell(0.4, "2023", "2024")).toBe("0.4% ’23");
    expect(annualCell(null, null, "2024")).toBe("n/a");
  });

  it("says when it is showing old data and retrying", () => {
    const f = freshness({ feed: "eod", delaySec: 0, asOf: now, fetchedAt: Date.UTC(2026, 10, 21, 9, 5), stale: true }, now);
    expect(f.stale).toBe(true);
    expect(f.line).toBe("Source unavailable. Showing data from 09:05 UTC, retrying");
  });

  it("ages and days", () => {
    expect(ago(now - 5000, now)).toBe("just now");
    expect(ago(now - 3 * 3600_000, now)).toBe("3h ago");
    expect(ago(now - 3 * 86_400_000, now)).toBe("3d ago");
    expect(dayLabel("2026-11-20")).toBe("20 Nov 2026");
    expect(dayLabel(null)).toBe("n/a");
  });

  it("backs off on repeated failures up to 8x", () => {
    expect(nextDelay(1000, 0)).toBe(1000);
    expect(nextDelay(1000, 2)).toBe(4000);
    expect(nextDelay(1000, 10)).toBe(8000);
  });
});

describe("source visibility", () => {
  const list = [
    { id: "cmc", enabled: false, reason: "no_key" },
    { id: "frankfurter", enabled: true },
  ] as never;

  it("hides a panel whose source is off, and while the list loads", () => {
    expect(sourceShown({ status: "ready", list }, "cmc")).toBe(false);
    expect(sourceShown({ status: "ready", list }, "frankfurter")).toBe(true);
    expect(sourceShown({ status: "ready", list }, "unknown")).toBe(false);
    expect(sourceShown({ status: "loading" }, "frankfurter")).toBe(false);
    expect(sourceShown({ status: "error" }, "frankfurter")).toBe(true);
  });

  it("keeps third-party embeds off unless the server says they are on", () => {
    expect(sourceShown({ status: "error" }, "tradingview")).toBe(false);
    expect(sourceShown({ status: "loading" }, "tradingview")).toBe(false);
    expect(sourceShown({ status: "ready", list: [{ id: "tradingview", enabled: true }] as never }, "tradingview")).toBe(true);
  });

  it("tells a switched-off source from a real failure", () => {
    expect(isSourceOff(new ApiError(503, "x", { code: "source_no_key" }))).toBe(true);
    expect(isSourceOff(new ApiError(503, "x", { code: "source_disabled" }))).toBe(true);
    expect(isSourceOff(new ApiError(503, "x", { code: "budget_exhausted" }))).toBe(false);
    expect(isSourceOff(new TypeError("offline"))).toBe(false);
  });
});
