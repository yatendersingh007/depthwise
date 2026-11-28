import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPOT_ONLY_NOTE } from "@/lib/markets";
import { addPriceAlert, freshStreamedPrice, liveRefPrice, STREAM_PRICE_MAX_AGE_MS, type AddAlertDeps, type LocalAlert, type StreamedPrice } from "@/features/server-alerts/addAlert";
import type { AlertInput } from "@/features/server-alerts/types";

/**
 * The add path behind useAlerts().add (hooks/useAlerts.ts passes these dependencies). The tests
 * run in plain Node, so the browser Notification API is stubbed on globalThis.
 */

function deps(over: Partial<AddAlertDeps> = {}) {
  const saved: LocalAlert[] = [];
  const created: AlertInput[] = [];
  const d: AddAlertDeps = {
    signedIn: false,
    livePrice: () => null,
    saveLocal: (a) => saved.push(a),
    createServer: async (input) => {
      created.push(input);
      return input;
    },
    onServerError: vi.fn(),
    newId: () => "id-1",
    now: () => 1_000,
    ...over,
  };
  return { d, saved, created };
}

describe("useAlerts add: notification permission", () => {
  const requestPermission = vi.fn(async () => "granted" as NotificationPermission);

  beforeEach(() => {
    requestPermission.mockClear();
    vi.stubGlobal("Notification", Object.assign(function Notification() {}, { permission: "default", requestPermission }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("adding a device alert never asks for notification permission", async () => {
    const { d, saved } = deps();
    await expect(addPriceAlert(d, "BTCUSDT", 70_000, 65_000)).resolves.toBe("local");
    expect(saved).toHaveLength(1);
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("nor does a server alert, or the device fallback when the server refuses", async () => {
    await addPriceAlert(deps({ signedIn: true }).d, "BTCUSDT", 70_000, 65_000);
    const failing = deps({ signedIn: true, createServer: async () => Promise.reject(new Error("limit reached")) });
    await expect(addPriceAlert(failing.d, "BTCUSDT", 70_000, 65_000)).resolves.toBe("local");
    expect(failing.saved).toHaveLength(1);
    expect(failing.d.onServerError).toHaveBeenCalledOnce();
    expect(requestPermission).not.toHaveBeenCalled();
  });
});

describe("useAlerts add: reference price", () => {
  it("a bell alert from a rewound cell is set against the live price, not the replayed close", async () => {
    // The rewound chart shows 40,000; the market is at 65,000. A level of 50,000 is below the live
    // price, so the alert must wait for a fall (against the replayed close it would wait for a rise).
    const live = vi.fn(async () => 65_000);
    const { d, saved } = deps({ livePrice: live });
    await addPriceAlert(d, "BTCUSDT", 50_000, 40_000, { interval: "1h" });
    expect(live).toHaveBeenCalledWith("BTCUSDT");
    expect(saved[0]).toMatchObject({ symbol: "BTCUSDT", price: 50_000, direction: "below", interval: "1h" });
  });

  it("the same applies to server alerts", async () => {
    const { d, created } = deps({ signedIn: true, livePrice: () => 65_000 });
    await expect(addPriceAlert(d, "BTCUSDT", 50_000, 40_000, { interval: "4h" })).resolves.toBe("server");
    expect(created[0]).toMatchObject({ interval: "4h", conditions: [{ kind: "price", op: "crosses_below", value: 50_000 }] });
  });

  it("falls back to the caller's price only when no live quote is available", async () => {
    expect(await liveRefPrice(() => null, "BTCUSDT", 40_000)).toBe(40_000);
    expect(await liveRefPrice(async () => Promise.reject(new Error("offline")), "BTCUSDT", 40_000)).toBe(40_000);
    expect(await liveRefPrice(() => Number.NaN, "BTCUSDT", 40_000)).toBe(40_000);
    expect(await liveRefPrice(() => 65_000, "BTCUSDT", 40_000)).toBe(65_000);
  });

  it("an explicit direction wins and skips the quote", async () => {
    const live = vi.fn(() => 65_000);
    const { d, saved } = deps({ livePrice: live });
    await addPriceAlert(d, "BTCUSDT", 50_000, 40_000, { direction: "above" });
    expect(saved[0].direction).toBe("above");
    expect(live).not.toHaveBeenCalled();
  });

  it("stores the chart interval with device alerts (and none when unknown)", async () => {
    const a = deps();
    await addPriceAlert(a.d, "ETHUSDT", 3_000, 2_900, { interval: "15m" });
    expect(a.saved[0].interval).toBe("15m");
    const b = deps();
    await addPriceAlert(b.d, "ETHUSDT", 3_000, 2_900);
    expect(b.saved[0]).not.toHaveProperty("interval");
  });

  it("server alerts default to 1m when no interval is given", async () => {
    const { d, created } = deps({ signedIn: true });
    await addPriceAlert(d, "ETHUSDT", 3_000, 2_900);
    expect(created[0].interval).toBe("1m");
  });
});

describe("useAlerts add: streamed price cache", () => {
  const cache = new Map<string, StreamedPrice>([["BTCUSDT", { price: 60_000, at: 1_000 }]]);

  it("uses a streamed price while the stream follows the symbol and the price is recent", () => {
    expect(freshStreamedPrice(cache, new Set(["BTCUSDT"]), "BTCUSDT", 1_000 + STREAM_PRICE_MAX_AGE_MS)).toBe(60_000);
  });

  it("ignores a price left over after the symbol's last alert fired and its stream closed", () => {
    // The old 60,000 would set a 65,000 alert as "above" while BTC trades at 70,000.
    expect(freshStreamedPrice(cache, new Set(), "BTCUSDT", 2_000)).toBeNull();
  });

  it("ignores a streamed price that is too old, even while followed", () => {
    expect(freshStreamedPrice(cache, new Set(["BTCUSDT"]), "BTCUSDT", 1_001 + STREAM_PRICE_MAX_AGE_MS)).toBeNull();
  });

  it("falls through to the fresh quote, so the direction comes from the current price", async () => {
    const { d, saved } = deps({
      livePrice: (s) => freshStreamedPrice(cache, new Set(), s, 3_600_000) ?? 70_000,
    });
    await addPriceAlert(d, "BTCUSDT", 65_000, 65_000);
    expect(saved[0].direction).toBe("below");
  });
});

describe("useAlerts add: symbols the server does not watch", () => {
  it("a signed-in user on a perp keeps a device alert without a doomed server request", async () => {
    const { d, saved, created } = deps({ signedIn: true });
    await expect(addPriceAlert(d, "BINANCE:BTCUSDT.P", 70_000, 65_000)).resolves.toBe("local");
    expect(created).toHaveLength(0);
    expect(saved).toHaveLength(1);
    expect(d.onServerError).toHaveBeenCalledOnce();
    expect(String((vi.mocked(d.onServerError).mock.calls[0][0] as Error).message)).toContain(SPOT_ONLY_NOTE);
  });

  it("a spot pair still goes to the server", async () => {
    const { d, saved, created } = deps({ signedIn: true });
    await expect(addPriceAlert(d, "BTCUSDT", 70_000, 65_000)).resolves.toBe("server");
    expect(created).toHaveLength(1);
    expect(saved).toHaveLength(0);
  });

  it("signed out, another venue's pair is a quiet device alert", async () => {
    const { d, saved } = deps();
    await expect(addPriceAlert(d, "BYBIT:BTCUSDT", 70_000, 65_000)).resolves.toBe("local");
    expect(saved).toHaveLength(1);
    expect(d.onServerError).not.toHaveBeenCalled();
  });
});
