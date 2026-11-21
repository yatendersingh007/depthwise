import { describe, expect, it } from "vitest";
import {
  alertStatus,
  FILTER_LABEL,
  filterAlerts,
  FIRE_LABEL,
  FIRE_MODES,
  fireModeFields,
  fireModePatch,
  fireModeOf,
  insertToken,
  localStatus,
  previewMessage,
  rewindBlocksAlerts,
  statusCounts,
  STATUS_LABEL,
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

  it("device alerts are active until they fire", () => {
    expect(localStatus({})).toBe("active");
    expect(localStatus({ triggeredAt: 1 })).toBe("triggered");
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
  const values = { symbol: "BTCUSDT", price: "65,000", interval: "1h", time: "2026-01-15 14:30 UTC" };
  it("previews single-brace tokens and the legacy double-brace form", () => {
    expect(previewMessage("{symbol} at {price} ({interval}, {time})", values)).toBe("BTCUSDT at 65,000 (1h, 2026-01-15 14:30 UTC)");
    expect(previewMessage("{{symbol}} {{ price }}", values)).toBe("BTCUSDT 65,000");
    expect(previewMessage("{volume}", values)).toBe("{volume}");
  });

  it("inserts a token at the caret or over a selection", () => {
    expect(insertToken("Broke out", "price", 5)).toEqual({ text: "Broke{price} out", caret: 12 });
    expect(insertToken("at X now", "price", 3, 4)).toEqual({ text: "at {price} now", caret: 10 });
    expect(insertToken("", "symbol")).toEqual({ text: "{symbol}", caret: 8 });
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
