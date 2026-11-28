import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Candle, Interval } from "../../lib/types";
import { drawingsBefore, replayCutoff, tagReplayDrawing } from "../drawings/replayCut";
import { normalizeDrawing, type Drawing } from "../drawings/model";
import { actionFor, resolveKeymap, shortcutSections } from "../drawings/shortcuts";
import { barOpenAt } from "./chart/time";
import { noLinks, type LinkGroup } from "./layouts/model";
import { clampDrag, snapDock } from "./replay/drag";
import { SPEEDS, nextSpeed } from "./replay/engine";
import { keysHint } from "./replay/ReplayButton";
import { rewindKeyAction } from "./replay/ReplayControls";
import { gotoDraftBad } from "./chart/goto";
import { closedBy, escapeExitsRewind, lockstepTargets, parseClock, parseDay, randomStartTime, randomWindow, startAt, typedStart } from "./replay/start";
import * as rewind from "./replay/store";

const api = vi.hoisted(() => ({ fetchKlines: vi.fn() }));
vi.mock("../../lib/api", () => ({ fetchKlines: api.fetchKlines }));

const HOUR = 3600;
const T0 = Date.UTC(2020, 0, 1) / 1000;
const series = (n: number, step: number, start = T0, base = 100): Candle[] =>
  Array.from({ length: n }, (_, i) => ({ time: start + i * step, open: base + i, high: base + i + 1, low: base + i - 1, close: base + i + 0.5, volume: 1 }));

/** A fake REST endpoint over fixed candle lists, per symbol and timeframe. */
function serve(data: Record<string, Candle[]>) {
  api.fetchKlines.mockImplementation(async (sym: string, iv: Interval, o: { endTime?: number; startTime?: number; limit: number }) => {
    const all = data[`${sym}:${iv}`] ?? [];
    return o.endTime != null ? all.filter((b) => b.time <= o.endTime!).slice(-o.limit) : all.filter((b) => b.time >= (o.startTime ?? 0)).slice(0, o.limit);
  });
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("speed keys", () => {
  it("steps through the speeds and stops at the ends", () => {
    expect(nextSpeed(1, 1)).toBe(2);
    expect(nextSpeed(5, 1)).toBe(10);
    expect(nextSpeed(10, 1)).toBe(10);
    expect(nextSpeed(1, -1)).toBe(1);
    expect(nextSpeed(3, -1)).toBe(2);
    expect(SPEEDS).toEqual([1, 2, 3, 5, 10]);
  });

  it("binds Shift+, and Shift+. by default, next to the step keys, and lists them", () => {
    const km = resolveKeymap({});
    const press = (code: string, shiftKey = false) => ({ code, shiftKey, altKey: false, ctrlKey: false, metaKey: false });
    expect(rewindKeyAction(press("Comma", true), km)).toBe("slower");
    expect(rewindKeyAction(press("Period", true), km)).toBe("faster");
    expect(rewindKeyAction(press("Comma"), km)).toBe("back");
    expect(actionFor(press("KeyJ"), km)).toBe("goTo");
    expect(actionFor(press("KeyU"), km)).toBe("viewBack");
    const chart = shortcutSections(km).find((s) => s.title === "Chart")!;
    expect(chart.rows.map((r) => r.keys)).toEqual(expect.arrayContaining(["Shift+,", "Shift+.", "J", "U", "Ctrl+S"]));
  });

  it("names every Rewind key in the toggle's tooltip", () => {
    expect(keysHint({ step: ".", back: ",", play: "K", slower: "Shift+,", faster: "Shift+." })).toBe(". step, , back, K play or pause, Shift+, slower, Shift+. faster");
    expect(keysHint({ step: ".", back: "", play: "K", slower: "", faster: "Shift+." })).toBe(". step, K play or pause, Shift+. faster");
  });
});

describe("start picking", () => {
  const now = Date.UTC(2026, 10, 22, 14, 5) / 1000;

  it("puts a random start a few hundred to a few thousand bars back, on a bar open", () => {
    expect(randomWindow("1m")).toEqual([300, 5000]);
    expect(randomWindow("1d")).toEqual([300, 1460]);
    const [min, max] = randomWindow("1M");
    expect(min).toBeGreaterThan(1);
    expect(max).toBeLessThanOrEqual(49);
    const early = randomStartTime("1h", now, () => 0);
    const late = randomStartTime("1h", now, () => 0.9999999);
    expect(early).toBe(barOpenAt(now - 300 * HOUR, "1h"));
    expect(late).toBeGreaterThanOrEqual(barOpenAt(now - 5000 * HOUR, "1h"));
    expect(late).toBeLessThan(early);
    expect(randomStartTime("1w", now, () => 0.5) % 1).toBe(0);
  });

  it("snaps a typed start to the bar it falls in", () => {
    expect(typedStart("2024-03-12", "14:37", "15m")).toBe(Date.UTC(2024, 2, 12, 14, 30) / 1000);
    expect(typedStart("2024-03-12", "", "1h")).toBe(Date.UTC(2024, 2, 12) / 1000);
    expect(typedStart("2024-03-12", "9:05", "1h")).toBe(Date.UTC(2024, 2, 12, 9) / 1000);
    expect(typedStart("bad", "", "1h")).toBeNull();
  });

  it("reads the typed time in the chart axis's zone, 24-hour", () => {
    // 09:15 in Mumbai is 03:45 UTC.
    expect(typedStart("2026-11-23", "09:15", "15m", "Asia/Kolkata")).toBe(Date.UTC(2026, 10, 23, 3, 45) / 1000);
    expect(typedStart("2026-11-23", "15:30", "1h", "Asia/Kolkata")).toBe(Date.UTC(2026, 10, 23, 10) / 1000);
    expect(typedStart("2026-11-23", "09:15", "15m", "UTC")).toBe(Date.UTC(2026, 10, 23, 9, 15) / 1000);
  });

  it("takes only 24-hour HH:MM text", () => {
    expect(parseClock("14:05")).toBe("14:05");
    expect(parseClock("9:05")).toBe("09:05");
    expect(parseClock("0905")).toBe("09:05");
    expect(parseClock(" 23:59 ")).toBe("23:59");
    expect(parseClock("24:00")).toBeNull();
    expect(parseClock("12:60")).toBeNull();
    expect(parseClock("2:05 PM")).toBeNull();
    expect(parseClock("")).toBeNull();
  });

  it("Escape exits Rewind unless something else owns the key", () => {
    const esc = { key: "Escape", defaultPrevented: false };
    expect(escapeExitsRewind(esc, true, false, false)).toBe(true);
    expect(escapeExitsRewind(esc, false, false, false)).toBe(false); // no rewind running
    expect(escapeExitsRewind(esc, true, true, false)).toBe(false); // typing or a panel/menu
    expect(escapeExitsRewind(esc, true, false, true)).toBe(false); // a drawing tool in hand takes the first one
    expect(escapeExitsRewind({ ...esc, defaultPrevented: true }, true, false, false)).toBe(false);
    expect(escapeExitsRewind({ key: "Enter", defaultPrevented: false }, true, false, false)).toBe(false);
  });
});

describe("dragging the Rewind bar", () => {
  const b = { cellW: 800, cellH: 500, barW: 400, barH: 44 };

  it("keeps the bar inside its cell", () => {
    expect(clampDrag({ x: 1000, y: -1000 }, b)).toEqual({ x: 194, y: -445 });
    expect(clampDrag({ x: -1000, y: 50 }, b)).toEqual({ x: -194, y: 0 });
    expect(clampDrag({ x: 0, y: 0 }, { ...b, barW: 900 })).toEqual({ x: 0, y: 0 });
  });

  it("snaps back into the dock when dropped near it", () => {
    expect(snapDock({ x: 5, y: -10 })).toBeNull();
    expect(snapDock({ x: 5, y: -40 })).toEqual({ x: 5, y: -40 });
  });
});

describe("lockstep replay of linked cells", () => {
  const links: (LinkGroup | null)[] = [1, 1, null, 1, ...noLinks().slice(4)];
  const charts = [
    { symbol: "BTCUSDT", interval: "1h" as Interval },
    { symbol: "ETHUSDT", interval: "4h" as Interval },
    { symbol: "SOLUSDT", interval: "1h" as Interval },
    { symbol: "XRPUSDT", interval: "1h" as Interval },
  ];

  it("follows with the cells in the replayed cell's group while the group shares its range", () => {
    expect(lockstepTargets(0, links, true, charts, 4)).toEqual([
      { cell: 1, symbol: "ETHUSDT", interval: "4h" },
      { cell: 3, symbol: "XRPUSDT", interval: "1h" },
    ]);
    expect(lockstepTargets(0, links, true, charts, 2)).toEqual([{ cell: 1, symbol: "ETHUSDT", interval: "4h" }]);
    expect(lockstepTargets(0, links, false, charts, 4)).toEqual([]);
    expect(lockstepTargets(2, links, true, charts, 4)).toEqual([]);
  });

  it("counts the follower's bars closed by the clock", () => {
    const bars = series(10, 4 * HOUR);
    expect(closedBy(bars, "4h", T0)).toBe(0);
    expect(closedBy(bars, "4h", T0 + 4 * HOUR)).toBe(1);
    expect(closedBy(bars, "4h", T0 + 9 * HOUR)).toBe(2);
    expect(closedBy(bars, "4h", T0 + 1e9)).toBe(10);
  });

  describe("in the store", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      serve({ "BTCUSDT:1h": series(400, HOUR), "ETHUSDT:4h": series(200, 4 * HOUR, T0, 1000) });
    });
    afterEach(() => {
      rewind.endReplay();
      rewind.setLockstep([]);
    });

    it("shows each follower its own bars up to the replay clock, and owns it for live data", async () => {
      rewind.setLockstep([{ cell: 1, symbol: "ETHUSDT", interval: "4h" }]);
      rewind.armReplay(0, "BTCUSDT", "1h");
      await rewind.startReplayAt(T0 + 100 * HOUR);
      await flush();
      await flush();
      let s = rewind.getReplay()!;
      expect(s.phase).toBe("active");
      expect(s.peers?.[1]?.bars.length).toBeGreaterThan(0);
      // Clock: close of the 1h bar opened at T0+100h = T0+101h. Closed 4h bars: opens up to T0+96h → 25 bars.
      expect(rewind.replayClock(s)).toBe(T0 + 101 * HOUR);
      expect(rewind.peerBars(s, 1)).toHaveLength(25);
      expect(rewind.rewindOwnsCell(s, 1, "ETHUSDT")).toBe(true);
      expect(rewind.rewindFollows(s, 1, "ETHUSDT")).toBe(true);
      expect(rewind.rewindOwnsCell(s, 1, "SOLUSDT")).toBe(false);
      expect(rewind.rewindOwnsCell(s, 2, "ETHUSDT")).toBe(false);
      // Its newest shown bar opened at T0+96h (5 Jan 2020, 00:00 UTC).
      expect(rewind.followerBadgeText(s, 1)).toBe("Rewind · linked · 05 Jan 20, 00:00 UTC");
      expect(rewind.followerBadgeText({ ...s, blind: true }, 1)).toBe("Rewind · linked · blind");

      // Three hours on, the 4h bar opened at T0+100h has closed too.
      for (let i = 0; i < 3; i++) rewind.step(1);
      s = rewind.getReplay()!;
      expect(rewind.peerBars(s, 1)).toHaveLength(26);
      // Stepping back hides it again: no future reveal on the follower either.
      rewind.step(-1);
      expect(rewind.peerBars(rewind.getReplay()!, 1)).toHaveLength(25);
    });

    it("loads followers that joined while the start bar was being picked", async () => {
      // The UI order: arm (the link groups are read then), pick a bar, start.
      rewind.armReplay(0, "BTCUSDT", "1h");
      rewind.setLockstep([{ cell: 1, symbol: "ETHUSDT", interval: "4h" }]);
      expect(rewind.getReplay()!.peers?.[1]?.bars).toEqual([]);
      expect(rewind.rewindOwnsCell(rewind.getReplay()!, 1, "ETHUSDT")).toBe(false); // still live while picking
      await rewind.startReplayAt(T0 + 100 * HOUR);
      await flush();
      await flush();
      expect(rewind.peerBars(rewind.getReplay()!, 1)).toHaveLength(25);
    });

    it("drops followers that leave the group and loads new ones", async () => {
      rewind.armReplay(0, "BTCUSDT", "1h");
      await rewind.startReplayAt(T0 + 100 * HOUR);
      expect(rewind.getReplay()!.peers).toEqual({});
      rewind.setLockstep([{ cell: 1, symbol: "ETHUSDT", interval: "4h" }]);
      await flush();
      await flush();
      expect(rewind.peerBars(rewind.getReplay()!, 1)).toHaveLength(25);
      rewind.setLockstep([]);
      expect(rewind.getReplay()!.peers).toEqual({});
      expect(rewind.rewindOwnsCell(rewind.getReplay()!, 1, "ETHUSDT")).toBe(false);
    });

    it("cuts a follower's drawings at its own newest replayed bar", async () => {
      rewind.setLockstep([{ cell: 1, symbol: "ETHUSDT", interval: "4h" }]);
      rewind.armReplay(0, "BTCUSDT", "1h");
      await rewind.startReplayAt(T0 + 100 * HOUR);
      await flush();
      await flush();
      const s = rewind.getReplay()!;
      expect(replayCutoff(s, 1, "ETHUSDT")).toBe(T0 + 96 * HOUR);
      expect(replayCutoff(s, 0, "BTCUSDT")).toBe(T0 + 100 * HOUR);
      expect(replayCutoff(s, 2, "SOLUSDT")).toBeNull();
    });
  });
});

describe("random and blind starts in the store", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    rewind.endReplay();
    rewind.setBlind(false);
  });

  it("starts a little way into the history when a random date is before it", async () => {
    const now = Math.floor(Date.now() / 1000);
    // Only 400 hourly bars exist, all well in the past; a random start is far older.
    serve({ "NEWUSDT:1h": series(400, HOUR, now - 2000 * HOUR) });
    rewind.armReplay(0, "NEWUSDT", "1h");
    await rewind.startReplayRandom(() => 0.99);
    const s = rewind.getReplay()!;
    expect(s.phase).toBe("active");
    expect(s.cursor).toBe(100);
    // The same date typed by hand is refused instead.
    rewind.armReplay(0, "NEWUSDT", "1h");
    await rewind.startReplayAt(now - 4000 * HOUR);
    expect(rewind.getReplay()!.phase).toBe("error");
  });

  it("hides the date in blind practice", async () => {
    serve({ "BTCUSDT:1h": series(400, HOUR) });
    rewind.setBlind(true);
    rewind.armReplay(0, "BTCUSDT", "1h");
    expect(rewind.getReplay()!.blind).toBe(true);
    await rewind.startReplayAt(T0 + 100 * HOUR);
    rewind.step(1);
    rewind.step(1);
    expect(rewind.rewindBadgeText(rewind.getReplay()!)).toBe("Rewind · blind · bar 2");
    rewind.setBlind(false);
    // Switching off mid-session waits for the next one: the running session stays blind.
    expect(rewind.getReplay()!.blind).toBe(true);
  });

  it("changes speed one step at a time", () => {
    rewind.setSpeed(2);
    expect(rewind.stepSpeed(1)).toBe(3);
    expect(rewind.stepSpeed(-1)).toBe(2);
    rewind.setSpeed(10);
    expect(rewind.stepSpeed(1)).toBe(10);
    rewind.setSpeed(1);
  });
});

describe("drawings made during a rewind", () => {
  const d = (id: string, times: number[], replayAt?: number): Drawing => ({ id, type: "trend", points: times.map((time) => ({ time, price: 1 })), ...(replayAt != null ? { replayAt } : {}) }) as Drawing;

  it("keeps a projection drawn during the rewind, but never shows it before it was drawn", () => {
    const projected = d("proj", [100, 900], 200);
    const hindsight = d("hind", [100, 900]);
    expect(drawingsBefore([projected, hindsight], 200).map((x) => x.id)).toEqual(["proj"]);
    expect(drawingsBefore([projected, hindsight], 150).map((x) => x.id)).toEqual([]);
    expect(drawingsBefore([projected, hindsight], null)).toHaveLength(2);
  });

  it("tags only drawings made on a rewound chart, and keeps the tag when saved", () => {
    expect(tagReplayDrawing(d("a", [1]), 300).replayAt).toBe(300);
    expect(tagReplayDrawing(d("a", [1]), null).replayAt).toBeUndefined();
    expect(tagReplayDrawing(d("a", [1]), -Infinity).replayAt).toBeUndefined();
    expect(normalizeDrawing({ id: "x", type: "trend", points: [{ time: 1, price: 2 }], replayAt: 300 })?.replayAt).toBe(300);
    expect(normalizeDrawing({ id: "x", type: "trend", points: [{ time: 1, price: 2 }], replayAt: "soon" })?.replayAt).toBeUndefined();
  });
});

describe("typed Rewind and go-to dates (24-hour text fields, no native picker)", () => {
  it("reads a real calendar day as YYYY-MM-DD and pads single digits", () => {
    expect(parseDay("2026-11-23")).toBe("2026-11-23");
    expect(parseDay(" 2026-1-5 ")).toBe("2026-01-05");
    expect(parseDay("2026-02-30")).toBeNull();
    expect(parseDay("2026-13-01")).toBeNull();
    expect(parseDay("23/11/2026")).toBeNull();
    expect(parseDay("")).toBeNull();
  });

  it("a day typed with single digits starts the same bar as the padded one, and a bad day starts nothing", () => {
    expect(typedStart("2026-1-5", "9:15", "1h", "Asia/Kolkata")).toBe(typedStart("2026-01-05", "09:15", "1h", "Asia/Kolkata"));
    expect(typedStart("2026-02-30", "09:15", "1h", "Asia/Kolkata")).toBeNull();
  });

  it("a start must be a real, non-blank day that is not in the future (the old native max)", () => {
    const now = Date.UTC(2026, 10, 28, 12) / 1000;
    expect(startAt("2026-11-27", "09:15", "1h", "UTC", now)).toBe(Date.UTC(2026, 10, 27, 9) / 1000);
    expect(startAt("2026-11-28", "09:15", "1h", "UTC", now)).toBe(Date.UTC(2026, 10, 28, 9) / 1000);
    // A time later today, or any later day, is refused: Start stays disabled.
    expect(startAt("2026-11-28", "13:15", "1h", "UTC", now)).toBeNull();
    expect(startAt("2026-11-29", "", "1h", "UTC", now)).toBeNull();
    expect(startAt("2026-02-30", "09:15", "1h", "UTC", now)).toBeNull();
    expect(startAt("   ", "09:15", "1h", "UTC", now)).toBeNull();
    expect(startAt("2026-11-27", "25:00", "1h", "UTC", now)).toBeNull();
    expect(startAt("2026-11-28", "", "1d", "UTC", now)).toBe(Date.UTC(2026, 10, 28) / 1000);
  });

  it("judges the day in the chart's zone, not UTC: an NSE morning is still a startable day", () => {
    // 02:00 IST on 28 Nov is 20:30 UTC on 27 Nov: 28 Nov is IST today, not a future day.
    const now = Date.UTC(2026, 10, 27, 20, 30) / 1000;
    expect(startAt("2026-11-28", "01:00", "1h", "Asia/Kolkata", now)).toBe(Date.UTC(2026, 10, 27, 19) / 1000);
    expect(startAt("2026-11-28", "03:00", "1h", "Asia/Kolkata", now)).toBeNull();
    expect(startAt("2026-11-29", "01:00", "1h", "Asia/Kolkata", now)).toBeNull();
  });

  it("blocks Go on a half-typed date or time instead of submitting the last valid value", () => {
    expect(gotoDraftBad("2026-02-30", null)).toBe(true);
    expect(gotoDraftBad("2026-1-5", null)).toBe(false);
    expect(gotoDraftBad(null, "2:05 PM")).toBe(true);
    expect(gotoDraftBad(null, "14:05")).toBe(false);
    expect(gotoDraftBad("", "")).toBe(false);
    expect(gotoDraftBad(null, null)).toBe(false); // untouched: the text field is the source
  });
});
