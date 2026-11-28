import { describe, expect, it, vi } from "vitest";
import { addPriceAlert, type AddAlertDeps } from "@/features/server-alerts/addAlert";
import { feedBadge, isBinanceSpot, isUnservedSymbol, UNSERVED_NOTE } from "./markets";
import { newAccount, placeOrder } from "./paper";

// data-lic-11: symbols on a venue this server has no feed for must never reach
// paper trading or alerts, which would present data we may not redistribute as if it were ours.

describe("isUnservedSymbol", () => {
  it("flags prefixes that are not our venues", () => {
    expect(isUnservedSymbol("NSE:NIFTY")).toBe(true);
    expect(isUnservedSymbol("NASDAQ:AAPL")).toBe(true);
    expect(isUnservedSymbol("FX_IDC:USDINR")).toBe(true);
    expect(isUnservedSymbol("BTCUSDT")).toBe(false);
    expect(isUnservedSymbol("BYBIT:BTCUSDT")).toBe(false);
    expect(isUnservedSymbol("okx:ethusdt.p")).toBe(false);
  });
});

describe("isBinanceSpot", () => {
  it("accepts only a plain Binance spot pair, like the backend's CRYPTO_PAIR_RE", () => {
    expect(isBinanceSpot("BTCUSDT")).toBe(true);
    expect(isBinanceSpot("BINANCE:BTCUSDT.P")).toBe(false);
    expect(isBinanceSpot("DHAN:NIFTY")).toBe(false);
    expect(isBinanceSpot("BTCUSDT.P")).toBe(false);
    expect(isBinanceSpot("M&M")).toBe(false);
    expect(isBinanceSpot("")).toBe(false);
  });
});

describe("guards", () => {
  it("paper trading refuses an unserved symbol before anything else", () => {
    const acc = newAccount(10_000, 0);
    const r = placeOrder(acc, { symbol: "NSE:RELIANCE", side: "buy", type: "market", qty: 1 }, 100, 1);
    expect(r.error).toBe(UNSERVED_NOTE);
    expect(r.account).toBe(acc);
  });

  it("alerts refuse an unserved symbol without saving anything", async () => {
    const saveLocal = vi.fn();
    const createServer = vi.fn();
    const d: AddAlertDeps = {
      signedIn: true,
      livePrice: () => null,
      saveLocal,
      createServer,
      onServerError: vi.fn(),
      newId: () => "x",
      now: () => 1,
    };
    await expect(addPriceAlert(d, "NASDAQ:AAPL", 200, 190)).rejects.toThrow(UNSERVED_NOTE);
    expect(saveLocal).not.toHaveBeenCalled();
    expect(createServer).not.toHaveBeenCalled();
  });
});

describe("feed badge for the header quote and chart legend", () => {
  it("reads LIVE while fresh and DELAYED once stalled", () => {
    const meta = { feed: "live" as const, delaySec: 0, asOf: 0 };
    expect(feedBadge(meta, 1000).text).toBe("LIVE");
    expect(feedBadge(meta, 6 * 60_000).text).toBe("DELAYED");
  });
});
