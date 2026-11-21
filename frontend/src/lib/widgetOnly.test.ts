import { describe, expect, it, vi } from "vitest";
import { addPriceAlert, type AddAlertDeps } from "@/features/server-alerts/addAlert";
import { feedBadge, isWidgetOnly, WIDGET_ONLY_NOTE } from "./markets";
import { newAccount, placeOrder } from "./paper";

// data-t0-turnoff / data-lic-11: symbols that only third-party widgets show must never reach
// paper trading or alerts, which would present data we may not redistribute as if it were ours.

describe("isWidgetOnly", () => {
  it("flags prefixes that are not our venues", () => {
    expect(isWidgetOnly("NSE:NIFTY")).toBe(true);
    expect(isWidgetOnly("NASDAQ:AAPL")).toBe(true);
    expect(isWidgetOnly("FX_IDC:USDINR")).toBe(true);
    expect(isWidgetOnly("BTCUSDT")).toBe(false);
    expect(isWidgetOnly("BYBIT:BTCUSDT")).toBe(false);
    expect(isWidgetOnly("okx:ethusdt.p")).toBe(false);
  });
});

describe("guards", () => {
  it("paper trading refuses a widget-only symbol before anything else", () => {
    const acc = newAccount(10_000, 0);
    const r = placeOrder(acc, { symbol: "NSE:RELIANCE", side: "buy", type: "market", qty: 1 }, 100, 1);
    expect(r.error).toBe(WIDGET_ONLY_NOTE);
    expect(r.account).toBe(acc);
  });

  it("alerts refuse a widget-only symbol without saving anything", async () => {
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
    await expect(addPriceAlert(d, "NASDAQ:AAPL", 200, 190)).rejects.toThrow(WIDGET_ONLY_NOTE);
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
