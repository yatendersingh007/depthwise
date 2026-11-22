import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setVenues, venuesFromRows } from "./markets";
import { closePosition, marketClosedReason, newAccount, onPrice, placeOrder, restoreAccount } from "./paper";

// data-step-3 / data-step-6: paper fills follow the market's trading calendar, and an account
// settles in one currency instead of a hard-coded USDT.

const NSE_ROWS = [
  { exchange: "binance", market: "spot", provider: { prefix: "BINANCE", assetClasses: ["crypto"], defaultQuote: "USDT" } },
  {
    exchange: "nsevendor",
    market: "spot",
    feed: "delayed",
    delaySec: 900,
    provider: { label: "NSE", prefix: "NSE", assetClasses: ["stock"], timezone: "Asia/Kolkata", calendarId: "XNSE", defaultQuote: "INR" },
  },
];

const SAT = Date.parse("2026-11-21T06:00:00Z");
const MON_OPEN = Date.parse("2026-11-23T03:45:00Z");
const MON_MID = Date.parse("2026-11-23T06:00:00Z");
const MON_AFTER = Date.parse("2026-11-23T11:00:00Z");

beforeEach(() => setVenues(venuesFromRows(NSE_ROWS)));
afterEach(() => setVenues([]));

describe("paper trading on a session market", () => {
  const inr = () => newAccount(1_000_000, 0, "INR");

  it("explains when a closed market opens", () => {
    expect(marketClosedReason("BTCUSDT", SAT)).toBeNull();
    expect(marketClosedReason("NSE:INFY", SAT)).toBe("National Stock Exchange of India is closed. It opens 2026-11-23 at 09:15 (Asia/Kolkata).");
    expect(marketClosedReason("NSE:INFY", MON_MID)).toBeNull();
  });

  it("refuses market orders while shut but lets a limit order wait for the open", () => {
    const r = placeOrder(inr(), { symbol: "NSE:INFY", side: "buy", type: "market", qty: 10 }, 1500, SAT);
    expect(r.error).toMatch(/is closed\. It opens 2026-11-23 at 09:15 .* Place a limit or stop order to work at the open\.$/);
    const marketableLimit = placeOrder(inr(), { symbol: "NSE:INFY", side: "buy", type: "limit", qty: 10, price: 1600 }, 1500, SAT);
    expect(marketableLimit.error).toMatch(/is closed/);

    const resting = placeOrder(inr(), { symbol: "NSE:INFY", side: "buy", type: "limit", qty: 10, price: 1490 }, 1500, SAT);
    expect(resting.error).toBeUndefined();
    expect(resting.account.orders).toHaveLength(1);

    // A stray print while shut never fills it; the same print in the session does.
    expect(onPrice(resting.account, "NSE:INFY", 1480, SAT).account.orders).toHaveLength(1);
    const filled = onPrice(resting.account, "NSE:INFY", 1480, MON_OPEN);
    expect(filled.account.orders).toHaveLength(0);
    expect(filled.account.positions["NSE:INFY"].qty).toBe(10);
    expect(filled.events[0].body).toBe("NSE:INFY at 1,480.00");
  });

  it("will not close a position after the close", () => {
    const opened = placeOrder(inr(), { symbol: "NSE:INFY", side: "buy", type: "market", qty: 10 }, 1500, MON_MID);
    expect(opened.error).toBeUndefined();
    const late = closePosition(opened.account, "NSE:INFY", 1510, MON_AFTER);
    expect(late.error).toMatch(/is closed\..*The position can be closed once it opens\.$/);
    const closed = closePosition(opened.account, "NSE:INFY", 1510, MON_MID);
    expect(closed.events[0].body).toBe("NSE:INFY at 1,510.00 · P&L +100.00 INR");
  });
});

describe("paper account currency", () => {
  it("only trades markets priced in the account's currency and names it in messages", () => {
    const usdt = newAccount(10_000, 0);
    expect(usdt.currency).toBe("USDT");
    expect(placeOrder(usdt, { symbol: "ETHBTC", side: "buy", type: "market", qty: 1 }, 0.03, MON_MID).error).toBe(
      "This paper account settles in USDT; ETHBTC is priced in BTC",
    );
    expect(placeOrder(usdt, { symbol: "NSE:INFY", side: "buy", type: "market", qty: 1 }, 1500, MON_MID).error).toBe(
      "This paper account settles in USDT; NSE:INFY is priced in INR",
    );
    expect(placeOrder(usdt, { symbol: "BTCUSDT", side: "buy", type: "market", qty: 1 }, 90_000, MON_MID).error).toBe(
      "Not enough margin: needs 90,000.00 USDT, 10,000.00 available",
    );
  });

  it("restores accounts saved before the field existed as USDT accounts", () => {
    const { currency: _c, ...legacy } = newAccount(5_000);
    expect(restoreAccount(legacy).currency).toBe("USDT");
    expect(restoreAccount({ ...legacy, currency: "INR" }).currency).toBe("INR");
  });
});
