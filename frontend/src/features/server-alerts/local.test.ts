import { describe, expect, it } from "vitest";
import { newAlertInput } from "./describe";
import {
  describeLocal,
  inputFromLocal,
  LOCAL_MIN_REFIRE_MS,
  localExpired,
  localFromInput,
  localMet,
  localNotice,
  markLocalFired,
  parseLocalAlerts,
  ruleMet,
  shouldFireLocal,
  type LocalAlert,
} from "./local";
import { bellPlacement } from "./scaleBell";
import type { AlertInput } from "./types";

const plain: LocalAlert = { id: "p", symbol: "BTCUSDT", price: 100, direction: "above", createdAt: 0 };

describe("device alert rules", () => {
  it("keeps the original level behaviour for plain alerts", () => {
    expect(localMet(plain, null, 100)).toBe(true);
    expect(localMet(plain, null, 99)).toBe(false);
    expect(localMet({ ...plain, direction: "below" }, null, 100)).toBe(true);
  });

  it("evaluates level and range operators like the server", () => {
    expect(ruleMet({ op: "crosses_above", value: 100 }, 99, 100)).toBe(true);
    expect(ruleMet({ op: "crosses_above", value: 100 }, null, 101)).toBe(false);
    expect(ruleMet({ op: "crosses_below", value: 100 }, 101, 99)).toBe(true);
    expect(ruleMet({ op: "crosses", value: 100 }, 101, 99)).toBe(true);
    expect(ruleMet({ op: "above", value: 100 }, null, 100)).toBe(false);
    expect(ruleMet({ op: "below", value: 100 }, null, 99)).toBe(true);
    expect(ruleMet({ op: "inside", value: 100, high: 110 }, null, 110)).toBe(true);
    expect(ruleMet({ op: "outside", value: 100, high: 110 }, null, 111)).toBe(true);
    expect(ruleMet({ op: "enters", value: 100, high: 110 }, 99, 100)).toBe(true);
    expect(ruleMet({ op: "enters", value: 100, high: 110 }, 101, 102)).toBe(false);
    expect(ruleMet({ op: "leaves", value: 100, high: 110 }, 109, 111)).toBe(true);
  });

  it("needs every rule to hold", () => {
    const both: LocalAlert = { ...plain, rules: [{ op: "above", value: 100 }, { op: "below", value: 120 }] };
    expect(localMet(both, null, 110)).toBe(true);
    expect(localMet(both, null, 125)).toBe(false);
  });
});

describe("device alert firing", () => {
  it("fires a one-off once, then never again", () => {
    expect(shouldFireLocal(plain, true, false, 1)).toBe(true);
    const fired = markLocalFired(plain, 1);
    expect(fired).toMatchObject({ triggeredAt: 1, fireCount: 1 });
    expect(shouldFireLocal(fired, true, false, 2)).toBe(false);
  });

  it("fires a repeating alert each time its rules turn true, after the cooldown", () => {
    const rep: LocalAlert = { ...plain, rules: [{ op: "above", value: 100 }], repeat: true, cooldownSec: 60 };
    expect(shouldFireLocal(rep, true, false, 1_000)).toBe(true);
    const once = markLocalFired(rep, 1_000);
    expect(once).toMatchObject({ lastFiredAt: 1_000, fireCount: 1 });
    expect(once.triggeredAt).toBeUndefined();
    expect(shouldFireLocal(once, true, true, 2_000)).toBe(false); // still true: no new edge
    expect(shouldFireLocal(once, true, false, 30_000)).toBe(false); // cooldown
    expect(shouldFireLocal(once, true, false, 61_000)).toBe(true);
    // Without a cooldown the refire floor still applies.
    const fast = { ...once, cooldownSec: 0 };
    expect(shouldFireLocal(fast, true, false, 1_000 + LOCAL_MIN_REFIRE_MS - 1)).toBe(false);
  });

  it("stops at its expiry", () => {
    const expiring = { ...plain, expiresAt: 500 };
    expect(localExpired(expiring, 500)).toBe(true);
    expect(shouldFireLocal(expiring, true, false, 600)).toBe(false);
    expect(shouldFireLocal(expiring, true, false, 400)).toBe(true);
  });
});

describe("device alerts from the editor", () => {
  const form = (over: Partial<AlertInput> = {}): AlertInput => ({
    ...newAlertInput("ETHUSDT", "4h", 3000),
    conditions: [{ kind: "price", op: "enters", value: 2900, high: 3100 }],
    name: " Range ",
    message: "{symbol} in range at {price}",
    triggerMode: "every_time",
    cooldownSec: 300,
    expiresAt: 9_999,
    toast: false,
    sound: true,
    ...over,
  });

  it("keeps the price rules, name, message, repeat, expiry and switches", () => {
    const a = localFromInput(form(), { id: "x", createdAt: 5, refPrice: 3200 });
    expect(a).toMatchObject({
      id: "x",
      symbol: "ETHUSDT",
      interval: "4h",
      name: "Range",
      rules: [{ op: "enters", value: 2900, high: 3100 }],
      repeat: true,
      cooldownSec: 300,
      expiresAt: 9_999,
      toast: false,
      sound: true,
      price: 2900,
      direction: "below", // the line sits under the live price
    });
    expect(describeLocal(a)).toBe("Price enters the range 2,900.00 to 3,100.00");
  });

  it("refuses indicator rules (they run on the server)", () => {
    expect(() => localFromInput(form({ conditions: [{ kind: "rsi", period: 14, op: "above", value: 70 }] }), { id: "x", createdAt: 0, refPrice: 1 })).toThrow(/Sign in/);
  });

  it("round-trips through the editor's form", () => {
    const a = localFromInput(form(), { id: "x", createdAt: 5, refPrice: 3200 });
    expect(inputFromLocal(a, "1h")).toMatchObject({ name: "Range", interval: "4h", triggerMode: "every_time", cooldownSec: 300, toast: false, conditions: a.rules!.map((r) => ({ kind: "price", ...r })) });
    // A plain level opens as "rises through" its price.
    expect(inputFromLocal(plain, "1h")).toMatchObject({ interval: "1h", triggerMode: "once", conditions: [{ kind: "price", op: "crosses_above", value: 100 }] });
  });

  it("fills the message tokens when it fires", () => {
    const a = localFromInput(form(), { id: "x", createdAt: 5, refPrice: 3200 });
    expect(localNotice(a, 3050.5, Date.UTC(2026, 0, 1, 12, 0))).toEqual({ title: "Range", body: "ETHUSDT in range at 3,050.50" });
    expect(localNotice(plain, 101, 0)).toEqual({ title: "BTCUSDT rose to 100.000", body: "Last price 101.000" });
  });
});

describe("price-scale bell placement", () => {
  const base = { hover: null, last: 100, lastY: 200, plotWidth: 600, paneHeight: 400, size: 22 };

  it("follows the crosshair, next to the price scale", () => {
    expect(bellPlacement({ ...base, hover: { y: 120, price: 105 } })).toEqual({ x: 574, y: 120, price: 105 });
  });

  it("falls back to the last price for keyboard users", () => {
    expect(bellPlacement(base)).toEqual({ x: 574, y: 200, price: 100 });
  });

  it("hides when the price is off the price pane or unknown", () => {
    expect(bellPlacement({ ...base, lastY: 395 })).toBeNull();
    expect(bellPlacement({ ...base, last: null, lastY: null })).toBeNull();
    expect(bellPlacement({ ...base, hover: { y: 5, price: 105 } })).toBeNull();
    expect(bellPlacement({ ...base, hover: { y: 100, price: -1 } })).toBeNull();
  });
});

describe("parseLocalAlerts", () => {
  const good = { id: "a1", symbol: "BTCUSDT", price: 100, direction: "above", createdAt: 1 };

  it.each([
    ["null", null],
    ["an object", {}],
    ["a string", "x"],
    ["a number", 7],
  ])("returns an empty list for %s", (_name, raw) => {
    expect(parseLocalAlerts(raw)).toEqual([]);
  });

  it("keeps well-formed entries and drops null and wrong-typed ones", () => {
    const raw = [good, null, 5, "x", [], { ...good, id: 3 }, { ...good, symbol: null }, { ...good, price: "100" }, { ...good, id: "a2" }];
    expect(parseLocalAlerts(raw).map((a) => a.id)).toEqual(["a1", "a2"]);
  });
});
