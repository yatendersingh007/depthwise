import { describe, expect, it } from "vitest";
import { engineConfig } from "./actions";
import { DEFAULT_SETTINGS, MAX_LEVERAGE, sanitizeSettings } from "./store";

describe("Lab settings from storage", () => {
  it("fills new fields for settings saved by older builds", () => {
    const old = { capital: 5000, commissionPct: 0.04, slippageBps: 1, slippageTicks: 0, tickSize: 0, fill: "close", bars: 0, portfolio: false, symbols: ["BTCUSDT"] };
    const s = sanitizeSettings(old);
    expect(s.range).toBe("all");
    expect(s.bars).toBe(DEFAULT_SETTINGS.bars);
    expect(s.makerFeePct).toBe(0.04);
    expect(s.leverage).toBe(1);
    expect(s.pyramiding).toBe(0);
    expect(s.market).toBe("spot");
    expect(s.intrabar).toBe(false);
    expect(s.fill).toBe("close");
    expect(sanitizeSettings({ ...old, bars: 20_000 }).range).toBe("bars");
  });

  it("drops out-of-range and malformed values", () => {
    const s = sanitizeSettings({ leverage: 1000, pyramiding: 2.7, range: "decade", from: -5, to: "x", market: "futures", symbols: ["btc usdt", "ETHUSDT", 3] });
    expect(s.leverage).toBe(DEFAULT_SETTINGS.leverage);
    expect(sanitizeSettings({ leverage: MAX_LEVERAGE }).leverage).toBe(MAX_LEVERAGE);
    expect(s.pyramiding).toBe(2);
    expect(s.range).toBe(DEFAULT_SETTINGS.range);
    expect(s.from).toBeNull();
    expect(s.to).toBeNull();
    expect(s.market).toBe("spot");
    expect(s.symbols).toEqual(["ETHUSDT"]);
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it("maps settings onto the engine", () => {
    const spot = engineConfig({ ...DEFAULT_SETTINGS, leverage: 3, pyramiding: 2, makerFeePct: 0.02 }, 1000);
    expect(spot).toMatchObject({ leverage: 3, pyramiding: 2, makerCommissionPct: 0.02, startTime: 1000 });
    expect(spot.funding).toBeUndefined();
    const perp = engineConfig({ ...DEFAULT_SETTINGS, market: "perp", fundingPct: 0.02 }, undefined, { BTCUSDT: [{ time: 1, ratePct: 0.01 }] });
    expect(perp.funding).toEqual({ ratePct: 0.02, history: { BTCUSDT: [{ time: 1, ratePct: 0.01 }] } });
    expect("startTime" in perp).toBe(false);
  });
});
