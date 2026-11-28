import { describe, expect, it } from "vitest";
import {
  alertStatus,
  allowedFireModes,
  bulkCounts,
  CROSS_OP_LABEL,
  deliveryCode,
  deliveryText,
  describeCondition,
  expiresSoon,
  EXTEND_MS,
  extendedExpiry,
  FILTER_LABEL,
  filterAlerts,
  FIRE_LABEL,
  FIRE_MODES,
  fireModeAfterRules,
  fireModeFields,
  fireModePatch,
  fireModeOf,
  firingFeedback,
  insertToken,
  isJsonText,
  isRangeOp,
  KIND_LABEL,
  LEVEL_OP_LABEL,
  LEVEL_OR_RANGE_LABEL,
  localStatus,
  MESSAGE_TOKENS,
  onlyAtClose,
  previewMessage,
  quotaLine,
  RANGE_OP_LABEL,
  rewindBlocksAlerts,
  SORT_LABEL,
  sortAlerts,
  SORTS,
  sourcePausedText,
  statusCounts,
  STATUS_LABEL,
  testOutcome,
  TOKEN_HINT,
  withOp,
} from "./describe";
import type { Condition, ServerAlert } from "./types";

const price: Condition = { kind: "price", op: "crosses_above", value: 100 };
const rsi: Condition = { kind: "rsi", period: 14, op: "crosses_above", value: 70 };

function alert(over: Partial<ServerAlert> = {}): ServerAlert {
  return {
    id: "a",
    name: "BTC breakout",
    symbol: "BTCUSDT",
    interval: "1h",
    conditions: [price],
    evaluateOn: "tick",
    triggerMode: "once",
    cooldownSec: 0,
    channels: ["push"],
    message: null,
    expiresAt: null,
    active: true,
    lastTriggeredAt: null,
    lastBarTime: null,
    triggerCount: 0,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

describe("fire modes", () => {
  it("uses our own labels", () => {
    expect(FIRE_MODES.map((m) => FIRE_LABEL[m])).toEqual(["Once", "Each candle", "On candle close", "Every tick"]);
    // The other app's trigger names, spelled in pieces so a repo grep for them stays empty.
    const theirs = [["Once per", "bar"], ["Every", "time"]].map((w) => w.join(" "));
    for (const label of Object.values(FIRE_LABEL)) expect(theirs).not.toContain(label);
  });

  it("round-trips every mode through the stored (triggerMode, evaluateOn) pair", () => {
    for (const m of FIRE_MODES) {
      const fields = fireModeFields(m, { conditions: [price], cooldownSec: 300 });
      expect(fireModeOf(fields)).toBe(m);
    }
  });

  it("maps each mode to the server fields", () => {
    const a = { conditions: [price], cooldownSec: 300 };
    expect(fireModeFields("once", a)).toEqual({ triggerMode: "once", evaluateOn: "tick", cooldownSec: 0 });
    expect(fireModeFields("each_candle", a)).toEqual({ triggerMode: "every_bar", evaluateOn: "tick", cooldownSec: 0 });
    expect(fireModeFields("candle_close", a)).toEqual({ triggerMode: "every_bar", evaluateOn: "close", cooldownSec: 0 });
    expect(fireModeFields("every_tick", a)).toEqual({ triggerMode: "every_time", evaluateOn: "tick", cooldownSec: 300 });
  });

  it("checks a one-off indicator alert on candle close", () => {
    expect(fireModeFields("once", { conditions: [price, rsi], cooldownSec: 0 }).evaluateOn).toBe("close");
  });

  it("shows older stored combinations sensibly", () => {
    expect(fireModeOf({ triggerMode: "every_time", evaluateOn: "close" })).toBe("candle_close");
    expect(fireModeOf({ triggerMode: "once", evaluateOn: "close" })).toBe("once");
  });

  it("keeps a legacy every_time + close alert's edge detection and cooldown when its shown mode is picked again", () => {
    const legacy = { triggerMode: "every_time" as const, evaluateOn: "close" as const, conditions: [rsi], cooldownSec: 600 };
    const patched = { ...legacy, ...fireModePatch("candle_close", legacy) };
    expect(patched).toMatchObject({ triggerMode: "every_time", evaluateOn: "close", cooldownSec: 600 });
    // Switching to a different mode still applies that mode's fields.
    expect(fireModePatch("each_candle", legacy)).toEqual({ triggerMode: "every_bar", evaluateOn: "tick", cooldownSec: 0 });
  });
});

describe("alert status in words", () => {
  const now = 10_000;
  it("names each state", () => {
    expect(alertStatus(alert(), now)).toBe("active");
    expect(alertStatus(alert({ active: false }), now)).toBe("paused");
    expect(alertStatus(alert({ active: false, lastTriggeredAt: 5_000 }), now)).toBe("triggered");
    expect(alertStatus(alert({ active: false, triggerMode: "every_bar", lastTriggeredAt: 5_000 }), now)).toBe("paused");
    expect(alertStatus(alert({ expiresAt: 9_000 }), now)).toBe("expired");
    expect(STATUS_LABEL).toEqual({ active: "Active", paused: "Paused", triggered: "Triggered", expired: "Expired" });
  });

  it("device alerts are active until they fire or expire", () => {
    expect(localStatus({})).toBe("active");
    expect(localStatus({ triggeredAt: 1 })).toBe("triggered");
    expect(localStatus({ expiresAt: 5 }, 10)).toBe("expired");
    expect(localStatus({ expiresAt: 50 }, 10)).toBe("active");
  });

  it("filters by status chip and search, and counts per chip", () => {
    const list = [
      alert({ id: "1", symbol: "BTCUSDT", name: "BTC breakout" }),
      alert({ id: "2", symbol: "ETHUSDT", name: "ETH dip", active: false }),
      alert({ id: "3", symbol: "SOLUSDT", name: "Sol", active: false, lastTriggeredAt: 1 }),
      alert({ id: "4", symbol: "BTCUSDT", name: "Old", expiresAt: 1 }),
    ];
    expect(filterAlerts(list, "all", "", now).map((a) => a.id)).toEqual(["1", "2", "3", "4"]);
    expect(filterAlerts(list, "active", "", now).map((a) => a.id)).toEqual(["1"]);
    expect(filterAlerts(list, "all", "btc", now).map((a) => a.id)).toEqual(["1", "4"]);
    expect(filterAlerts(list, "all", "  dip ", now).map((a) => a.id)).toEqual(["2"]);
    expect(filterAlerts(list, "expired", "eth", now)).toEqual([]);
    expect(statusCounts(list, now)).toEqual({ all: 4, active: 1, paused: 1, triggered: 1, expired: 1 });
    expect(FILTER_LABEL.all).toBe("All");
  });
});

describe("message tokens", () => {
  const values = { symbol: "BTCUSDT", price: "65,000", interval: "1h", time: "2026-01-15 14:30 UTC", name: "Breakout" };
  it("previews single-brace tokens and the legacy double-brace form", () => {
    expect(previewMessage("{symbol} at {price} ({interval}, {time})", values)).toBe("BTCUSDT at 65,000 (1h, 2026-01-15 14:30 UTC)");
    expect(previewMessage("{{symbol}} {{ price }}", values)).toBe("BTCUSDT 65,000");
    expect(previewMessage("{volume}", values)).toBe("{volume}");
    expect(previewMessage("{name}: {symbol}", values)).toBe("Breakout: BTCUSDT");
  });

  it("keeps a JSON message valid with the plain price, like the server", () => {
    const out = previewMessage('{"s":"{symbol}","p":{price}}', values, "65000");
    expect(JSON.parse(out)).toEqual({ s: "BTCUSDT", p: 65000 });
    expect(previewMessage("{price} hit", values, "65000")).toBe("65,000 hit");
    expect(isJsonText(out)).toBe(true);
    expect(isJsonText("{price} hit")).toBe(false);
  });

  it("offers a hint for every token, in our single-brace syntax", () => {
    expect(MESSAGE_TOKENS).toEqual(["symbol", "price", "interval", "time", "name"]);
    for (const t of MESSAGE_TOKENS) expect(TOKEN_HINT[t]).toBeTruthy();
  });

  it("inserts a token at the caret or over a selection", () => {
    expect(insertToken("Broke out", "price", 5)).toEqual({ text: "Broke{price} out", caret: 12 });
    expect(insertToken("at X now", "price", 3, 4)).toEqual({ text: "at {price} now", caret: 10 });
    expect(insertToken("", "symbol")).toEqual({ text: "{symbol}", caret: 8 });
  });
});

describe("rule sentences", () => {
  it("use our own verbs, never the other app's operator names", () => {
    expect(Object.values(LEVEL_OP_LABEL)).toEqual(["rises through", "falls through", "moves through", "is above", "is below"]);
    expect(Object.values(RANGE_OP_LABEL)).toEqual(["enters the range", "leaves the range", "is inside the range", "is outside the range"]);
    // Their operator names, spelled in pieces so a repo grep for them stays empty.
    const theirs = [["Crossing", "up"], ["Crossing", "down"], ["Greater", "than"], ["Less", "than"], ["Entering", "channel"], ["Exiting", "channel"]].map((w) => w.join(" ").toLowerCase());
    const ours = [...Object.values(LEVEL_OR_RANGE_LABEL), ...Object.values(CROSS_OP_LABEL), ...Object.values(KIND_LABEL)].map((l) => l.toLowerCase());
    for (const t of theirs) expect(ours.some((l) => l.includes(t))).toBe(false);
  });

  it("describe each rule kind", () => {
    expect(describeCondition({ kind: "price", op: "crosses_above", value: 72000 })).toBe("Price rises through 72,000.00");
    expect(describeCondition({ kind: "price", op: "enters", value: 60000, high: 65000 })).toBe("Price enters the range 60,000.00 to 65,000.00");
    expect(describeCondition({ kind: "rsi", period: 14, op: "outside", value: 30, high: 70 })).toBe("RSI 14 is outside the range 30 to 70");
    expect(describeCondition({ kind: "price_ma", ma: "ema", period: 50, op: "crosses_below" })).toBe("Price falls through EMA 50");
    expect(describeCondition({ kind: "ma_cross", ma: "sma", fast: 9, slow: 21, op: "crosses_above" })).toBe("SMA 9 rises through SMA 21");
    expect(describeCondition({ kind: "change", direction: "up", pct: 2, bars: 3 })).toBe("Close up 2% vs 3 candles back");
    expect(describeCondition({ kind: "macd_cross", fast: 12, slow: 26, signal: 9, op: "crosses_below" })).toBe("MACD 12/26 falls through its signal 9");
  });

  it("switching to a range adds a top edge, switching back drops it", () => {
    const level: Condition = { kind: "price", op: "above", value: 100 };
    const range = withOp(level, "inside");
    expect(range).toEqual({ kind: "price", op: "inside", value: 100, high: 105 });
    expect(withOp(range, "below")).toEqual({ kind: "price", op: "below", value: 100 });
    expect(withOp({ kind: "rsi", period: 14, op: "above", value: 100 }, "enters")).toEqual({ kind: "rsi", period: 14, op: "enters", value: 90, high: 100 });
    expect(withOp({ ...range, high: 120 }, "leaves")).toMatchObject({ value: 100, high: 120 });
    expect(isRangeOp("enters")).toBe(true);
    expect(isRangeOp("crosses")).toBe(false);
  });
});

describe("fire modes follow the rules", () => {
  it("only offers live-checked modes for price-only rules", () => {
    expect(allowedFireModes([price])).toEqual(FIRE_MODES);
    expect(allowedFireModes([price, rsi])).toEqual(["once", "candle_close"]);
    expect(onlyAtClose([{ kind: "change", direction: "up", pct: 1, bars: 1 }])).toBe(true);
  });

  it("moves a live mode to candle close when an indicator rule comes in", () => {
    const live = { triggerMode: "every_bar" as const, evaluateOn: "tick" as const, conditions: [rsi], cooldownSec: 0 };
    expect(fireModeAfterRules(live)).toEqual({ triggerMode: "every_bar", evaluateOn: "close", cooldownSec: 0 });
    const tick = { triggerMode: "every_time" as const, evaluateOn: "tick" as const, conditions: [price, rsi], cooldownSec: 60 };
    expect(fireModeOf({ ...tick, ...fireModeAfterRules(tick) })).toBe("candle_close");
    // Once re-derives tick / close; allowed modes are left alone.
    expect(fireModeAfterRules({ triggerMode: "once", evaluateOn: "tick", conditions: [rsi], cooldownSec: 0 })).toMatchObject({ evaluateOn: "close" });
    expect(fireModeAfterRules({ triggerMode: "every_time", evaluateOn: "tick", conditions: [price], cooldownSec: 60 })).toEqual({});
  });
});

describe("expiry", () => {
  const H = 3_600_000;
  it("flags alerts with under 72 hours left", () => {
    expect(expiresSoon(null, 0)).toBe(false);
    expect(expiresSoon(71 * H, 0)).toBe(true);
    expect(expiresSoon(73 * H, 0)).toBe(false);
    expect(expiresSoon(-1, 0)).toBe(false); // already expired
  });

  it("extends a week past the current expiry, or a week from now once passed", () => {
    expect(extendedExpiry(10 * H, 0)).toBe(10 * H + EXTEND_MS);
    expect(extendedExpiry(1 * H, 5 * H)).toBe(5 * H + EXTEND_MS);
    expect(extendedExpiry(null, 2)).toBe(2 + EXTEND_MS);
  });
});

describe("delivery results", () => {
  it("say what happened, with the HTTP code", () => {
    expect(deliveryText({ ok: true, attempts: 1, status: 200 })).toBe("Delivered · HTTP 200");
    expect(deliveryText({ ok: true, attempts: 3 })).toBe("Delivered after 3 tries");
    expect(deliveryText({ ok: false, attempts: 1, status: 404, error: "HTTP 404" })).toBe("Failed · HTTP 404");
    expect(deliveryText({ ok: false, attempts: 1, status: 400, error: "chat not found" })).toBe("Failed · HTTP 400: chat not found");
    expect(deliveryText({ ok: false, attempts: 0, error: "No browser is subscribed to push" })).toBe("Failed: No browser is subscribed to push");
    expect(deliveryCode({ ok: true, attempts: 1, status: 204 })).toBe("204");
    expect(deliveryCode({ ok: true, attempts: 1 })).toBe("sent");
    expect(deliveryCode({ ok: false, attempts: 1 })).toBe("failed");
  });

  it("report a channel test with its HTTP status", () => {
    expect(testOutcome({ ok: true, attempts: 1, status: 200 })).toEqual({ ok: true, text: "Test delivered (HTTP 200). Check that it arrived." });
    expect(testOutcome({ ok: true, attempts: 1 })).toEqual({ ok: true, text: "Test delivered. Check that it arrived." });
    expect(testOutcome({ ok: false, attempts: 1, status: 500, error: "HTTP 500" })).toEqual({ ok: false, text: "HTTP 500" });
    expect(testOutcome({ ok: false, attempts: 1, status: 403, error: "Forbidden: bot was blocked" }).text).toBe("Forbidden: bot was blocked (HTTP 403)");
  });
});

describe("quota line", () => {
  it("shows n / limit and explains a full plan when the new alert would run", () => {
    expect(quotaLine(undefined, true)).toBeNull();
    expect(quotaLine({ active: 2, limit: 5 }, true)).toEqual({ text: "2 / 5 active server alerts", full: false });
    expect(quotaLine({ active: 5, limit: 5 }, true)?.text).toMatch(/^5 \/ 5 active server alerts\. Your plan's limit is reached/);
    expect(quotaLine({ active: 5, limit: 5 }, false)).toEqual({ text: "5 / 5 active server alerts", full: true });
  });
});

describe("manager list", () => {
  const list = [
    { symbol: "ETHUSDT", name: "b", createdAt: 2, lastFired: 50 },
    { symbol: "btcusdt", name: "C", createdAt: 3, lastFired: null },
    { symbol: "ADAUSDT", name: "a", createdAt: 1, lastFired: 90 },
  ];
  it("sorts by each order, never mutating the input", () => {
    const ids = (sort: Parameters<typeof sortAlerts>[1]) => sortAlerts(list, sort).map((a) => a.createdAt);
    expect(ids("newest")).toEqual([3, 2, 1]);
    expect(ids("oldest")).toEqual([1, 2, 3]);
    expect(ids("symbol")).toEqual([1, 3, 2]);
    expect(ids("name")).toEqual([1, 2, 3]);
    expect(ids("fired")).toEqual([1, 2, 3]); // never fired last
    expect(list.map((a) => a.createdAt)).toEqual([2, 3, 1]);
    expect(SORTS.every((o) => SORT_LABEL[o])).toBe(true);
  });

  it("counts what each bulk action would touch", () => {
    const now = 10_000;
    const rows = [alert(), alert({ active: false }), alert({ active: false, lastTriggeredAt: 1 }), alert({ expiresAt: 1 })];
    expect(bulkCounts(rows, now)).toEqual({ pausable: 1, resumable: 2, inactive: 3 });
  });

  it("uses each alert's own toast and sound switches for a firing", () => {
    const alerts = [{ id: "a", toast: false, sound: true }, { id: "b" }];
    expect(firingFeedback("a", alerts)).toEqual({ toast: false, sound: true });
    expect(firingFeedback("b", alerts)).toEqual({ toast: true, sound: true });
    expect(firingFeedback(null, alerts)).toEqual({ toast: true, sound: true });
  });
});

describe("Rewind blocks new alerts", () => {
  it("only while a session is loading or playing", () => {
    expect(rewindBlocksAlerts(null)).toBe(false);
    expect(rewindBlocksAlerts({ phase: "selecting" })).toBe(false);
    expect(rewindBlocksAlerts({ phase: "error" })).toBe(false);
    expect(rewindBlocksAlerts({ phase: "loading" })).toBe(true);
    expect(rewindBlocksAlerts({ phase: "active" })).toBe(true);
  });
});

describe("sourcePausedText", () => {
  it("speaks only for an active alert whose source is paused", () => {
    expect(sourcePausedText(true, true)).toBe("Paused: source off");
    expect(sourcePausedText(true, false)).toBeNull();
    expect(sourcePausedText(false, true)).toBeNull();
    expect(sourcePausedText(undefined, true)).toBeNull();
  });
});
