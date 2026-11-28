import { describe, expect, it } from "vitest";
import type { Caller } from "./caller.js";
import type { QuoteRow } from "./history.js";
import type { DhanInstrument } from "./instruments.js";
import { QuoteSnapshots, SNAPSHOT_CLOSED_MS, SNAPSHOT_IDLE_MS, SNAPSHOT_MAX_SETS, SNAPSHOT_OPEN_MS } from "./quoteSnapshot.js";

/** No network and no real timers: a fake clock, a hand-driven timer queue and a counting quote function. */
const OPEN = Date.UTC(2026, 10, 20, 5, 0, 0); // Friday 10:30 IST, NSE open
const SHUT = Date.UTC(2026, 10, 21, 5, 0, 0); // Saturday

const stock = (n: number): DhanInstrument => ({
  symbol: `S${n}`,
  segment: "NSE_EQ",
  securityId: String(10_000 + n),
  instrument: "EQUITY",
  exchange: "NSE",
  name: `Stock ${n}`,
  underlying: `S${n}`,
  assetClass: "stock",
  tickSize: 0.05,
  lotSize: 1,
  calendarId: "XNSE",
});

function rig(start: number, opts: { universe?: number; active?: () => boolean; maxSets?: number } = {}) {
  const universe = Array.from({ length: opts.universe ?? 2500 }, (_, i) => stock(i));
  const state = { now: start, price: 100, fail: false };
  const timers: { id: number; fn: () => void; at: number; ms: number }[] = [];
  const cleared: number[] = [];
  let nextId = 1;
  const calls: { size: number; priority: string; caller: Caller }[] = [];
  const snaps = new QuoteSnapshots({
    quotes: async (list, priority, caller) => {
      calls.push({ size: list.length, priority, caller });
      if (state.fail && priority === "background") throw new Error("Dhan is down");
      return new Map<DhanInstrument, QuoteRow>(list.map((i) => [i, { last_price: state.price }]));
    },
    now: () => state.now,
    active: opts.active ?? (() => true),
    maxSets: opts.maxSets,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ id, fn, at: state.now + ms, ms });
      return id;
    },
    clearTimer: (t) => {
      const i = timers.findIndex((x) => x.id === t);
      if (i >= 0) timers.splice(i, 1);
      cleared.push(t as number);
    },
  });
  const symbols = (list = universe) => list.map((i) => i.symbol);
  const read = (caller: Caller = "anonymous", list = universe) => snaps.read(symbols(list), async () => list, caller);
  /** Moves the clock to the earliest timer and runs it, then lets the refresh it starts finish. */
  const fire = async () => {
    timers.sort((a, b) => a.at - b.at);
    const t = timers.shift()!;
    state.now = Math.max(state.now, t.at);
    t.fn();
    for (let i = 0; i < 50; i++) await Promise.resolve();
    await new Promise((r) => setImmediate(r));
  };
  return { universe, state, timers, cleared, calls, snaps, read, fire, symbols };
}

describe("QuoteSnapshots", () => {
  it("starts nothing until someone asks, then fills the list once, billed to the caller", async () => {
    const r = rig(OPEN);
    expect(r.snaps.running).toBe(false);
    expect(r.calls).toHaveLength(0);
    const { quotes } = await r.read("anonymous");
    expect(quotes.size).toBe(2500);
    // 2500 instruments are three calls of at most 1000, at interactive priority for the one who asked.
    expect(r.calls).toEqual([
      { size: 1000, priority: "interactive", caller: "anonymous" },
      { size: 1000, priority: "interactive", caller: "anonymous" },
      { size: 500, priority: "interactive", caller: "anonymous" },
    ]);
    expect(r.snaps.running).toBe(true);
  });

  it("refreshes every 5 s while the exchange is open, as the server's own background calls", async () => {
    const r = rig(OPEN);
    await r.read();
    r.calls.length = 0;
    expect(r.timers.map((t) => t.ms)).toEqual([SNAPSHOT_OPEN_MS]);
    const delays: number[] = [];
    for (let i = 0; i < 4; i++) {
      delays.push(r.timers[0].ms);
      r.state.price = 101 + i;
      await r.read(); // a visitor keeps the list from going idle
      await r.fire();
    }
    expect(delays).toEqual([5000, 5000, 5000, 5000]);
    expect(r.snaps.ticks).toBe(4);
    // Three calls per refresh, each at background priority for "system": never a visitor's or the owner's interactive call.
    expect(r.calls).toHaveLength(12);
    expect(r.calls.every((c) => c.priority === "background" && c.caller === "system")).toBe(true);
    expect((await r.read()).quotes.get(r.universe[0])).toEqual({ last_price: 104 });
    expect(r.state.now - OPEN).toBe(20_000);
  });

  it("refreshes every 60 s while every exchange of the list is shut", async () => {
    const r = rig(SHUT);
    await r.read();
    r.calls.length = 0;
    const delays: number[] = [];
    for (let i = 0; i < 3; i++) {
      delays.push(r.timers[0].ms);
      await r.read();
      await r.fire();
    }
    expect(delays).toEqual([60_000, 60_000, 60_000]);
    expect(SNAPSHOT_CLOSED_MS).toBe(60_000);
    expect(r.calls).toHaveLength(9);
  });

  it("switches to the 5 s cadence when the market opens", async () => {
    // 03:30 UTC is 09:00 IST, a quarter hour before the NSE opens.
    const r = rig(Date.UTC(2026, 10, 20, 3, 30, 0));
    await r.read();
    expect(r.timers[0].ms).toBe(60_000);
    r.state.now = Date.UTC(2026, 10, 20, 4, 0, 0); // 09:30 IST, open
    await r.read();
    await r.fire();
    expect(r.timers[0].ms).toBe(5000);
  });

  it("costs the same calls for one visitor or a hundred", async () => {
    const totals: number[] = [];
    for (const visitors of [1, 10, 100]) {
      const r = rig(OPEN);
      for (let v = 0; v < visitors; v++) await r.read(v % 2 ? "anonymous" : "member");
      await r.fire();
      await r.read();
      await r.fire();
      totals.push(r.calls.length);
    }
    // One fill and two refreshes of three calls each, whatever the visitor count.
    expect(totals).toEqual([9, 9, 9]);
  });

  it("visitors arriving during the first fill share it", async () => {
    const r = rig(OPEN);
    const reads = await Promise.all(Array.from({ length: 20 }, () => r.read("anonymous")));
    expect(reads.every((x) => x.quotes.size === 2500)).toBe(true);
    expect(r.calls).toHaveLength(3);
  });

  it("keeps a chunk's old rows when its refresh fails, and keeps trying", async () => {
    const r = rig(OPEN);
    await r.read();
    r.state.fail = true;
    r.state.price = 999;
    await r.fire();
    expect((await r.read()).quotes.get(r.universe[0])).toEqual({ last_price: 100 });
    r.state.fail = false;
    await r.fire();
    expect((await r.read()).quotes.get(r.universe[0])).toEqual({ last_price: 999 });
  });

  it("refuses a list whose first fill failed, and fills it again on the next ask", async () => {
    const r = rig(OPEN);
    let fail = true;
    const failing = new QuoteSnapshots({
      quotes: async (list) => {
        if (fail) throw new Error("budget used up");
        return new Map(list.map((i) => [i, { last_price: 1 }]));
      },
      now: () => r.state.now,
      active: () => true,
      setTimer: () => 0,
      clearTimer: () => {},
    });
    await expect(failing.read(r.symbols(), async () => r.universe, "anonymous")).rejects.toThrow("budget used up");
    expect(failing.size).toBe(0);
    expect(failing.running).toBe(false);
    fail = false;
    expect((await failing.read(r.symbols(), async () => r.universe, "anonymous")).quotes.size).toBe(2500);
  });

  it("drops a list nobody read for two minutes and stops the timer when none is left", async () => {
    const r = rig(OPEN);
    await r.read();
    expect(r.snaps.size).toBe(1);
    r.state.now += SNAPSHOT_IDLE_MS + 1;
    r.calls.length = 0;
    await r.fire();
    expect(r.snaps.size).toBe(0);
    expect(r.calls).toHaveLength(0);
    expect(r.snaps.running).toBe(false);
    expect(r.timers).toHaveLength(0);
  });

  it("stops asking, and drops its lists, once the public feed is switched off", async () => {
    let active = true;
    const r = rig(OPEN, { active: () => active });
    await r.read();
    active = false;
    r.calls.length = 0;
    await r.fire();
    expect(r.calls).toHaveLength(0);
    expect(r.snaps.size).toBe(0);
    expect(r.snaps.running).toBe(false);
  });

  it("shutdown clears the timer, drops the lists and refuses later reads", async () => {
    const r = rig(OPEN);
    await r.read();
    expect(r.snaps.running).toBe(true);
    r.snaps.stop();
    expect(r.snaps.running).toBe(false);
    expect(r.timers).toHaveLength(0);
    expect(r.cleared).toHaveLength(1);
    expect(r.snaps.size).toBe(0);
    await expect(r.read()).rejects.toThrow(/stopped/);
    expect(r.timers).toHaveLength(0);
  });

  it("a refresh in flight when the server stops does not arm another timer", async () => {
    const r = rig(OPEN);
    await r.read();
    r.timers.sort((a, b) => a.at - b.at);
    const t = r.timers.shift()!;
    t.fn(); // the tick starts a refresh ...
    r.snaps.stop(); // ... and shutdown arrives before it finishes
    for (let i = 0; i < 50; i++) await Promise.resolve();
    await new Promise((x) => setImmediate(x));
    expect(r.timers).toHaveLength(0);
    expect(r.snaps.running).toBe(false);
  });

  it("keeps at most a few lists, dropping the least recently read", async () => {
    const r = rig(OPEN, { universe: 30 });
    for (let k = 0; k < SNAPSHOT_MAX_SETS + 3; k++) {
      r.state.now += 10;
      await r.read("anonymous", r.universe.slice(0, 10 + k));
    }
    expect(r.snaps.size).toBe(SNAPSHOT_MAX_SETS);
  });

  it("peek hands out fresh rows only, so a stalled refresh cannot pin a price", async () => {
    const r = rig(OPEN, { universe: 10 });
    await r.read();
    expect(r.snaps.peek(r.universe.slice(0, 3)).size).toBe(3);
    expect(r.snaps.peek([stock(999)]).size).toBe(0);
    r.state.now += 3 * SNAPSHOT_OPEN_MS + 1;
    expect(r.snaps.peek(r.universe).size).toBe(0);
  });
});
