import { afterEach, describe, expect, it, vi } from "vitest";
import { addPriceAlert, type AddAlertDeps } from "@/features/server-alerts/addAlert";
import { createServerAlert } from "@/features/server-alerts/store";
import { submitOrder } from "@/features/execution/store";
import { AI_CHARTS_ONLY_NOTE } from "@/features/ai-analyst/useCopilot";
import { ApiError, fetchKlines, fetchTickers, searchSymbols } from "./api";
import {
  accessOfError,
  accessOfFrame,
  INDIA_DEFAULTS,
  indiaNotice,
  INDIA_UNAVAILABLE,
  isIndianSymbol,
  listingOf,
  NO_INDIA,
  parseIndiaStatus,
  refusedInBatch,
  searchRowOf,
  unavailableView,
  type IndiaStatus,
} from "./indianData";
import {
  calendarIdOf,
  rememberInstruments,
  sessionFeedBadge,
  CHARTS_ONLY_NOTE,
  exchangeInfo,
  fallbackInterval,
  intervalsFor,
  isChartsOnly,
  isUnservedSymbol,
  parseSymbol,
  qualify,
  setVenues,
  supportsInterval,
  toOfferedVenue,
  tryParseSymbol,
  venuesFromRows,
} from "./markets";
import { accountCurrencyFor, newAccount, placeOrder } from "./paper";

// Indian market data (provider "dhan", prefix DHAN:): served only through the server's own Dhan
// login, and licensed for charts only. These cover the client side of that: ids, intervals, how
// refusals are read, and every feature that must refuse an Indian symbol.

afterEach(() => {
  vi.unstubAllGlobals();
  setVenues([]);
});

const IDS = ["DHAN:NIFTY", "DHAN:M&M", "DHAN:RELIANCE.BSE", "DHAN:NIFTY-DEC26-FUT", "DHAN:CRUDEOIL-DEC26-FUT", "DHAN:GIFTNIFTY"];

describe("Indian symbol ids round-trip", () => {
  it("parse to the dhan venue and qualify back unchanged, before and after the server's venue list", () => {
    for (const id of IDS) {
      const ref = tryParseSymbol(id);
      expect(ref, id).not.toBeNull();
      expect(ref!.exchange).toBe("dhan");
      expect(ref!.market).toBe("spot");
      expect(qualify(ref!)).toBe(id);
      expect(isUnservedSymbol(id), id).toBe(false);
      expect(isIndianSymbol(id)).toBe(true);
    }
    expect(parseSymbol("DHAN:M&M").symbol).toBe("M&M");
    expect(parseSymbol("DHAN:RELIANCE.BSE").symbol).toBe("RELIANCE.BSE");
    setVenues(venuesFromRows([{ exchange: "dhan", market: "spot", provider: { prefix: "DHAN", chartsOnly: true, perUser: true } }]));
    for (const id of IDS) expect(qualify(parseSymbol(id))).toBe(id);
  });

  it("survive layout, watchlist and storage round-trips (JSON) and are never moved to another venue", () => {
    const saved = JSON.parse(JSON.stringify({ charts: [{ symbol: "DHAN:M&M" }], watchlist: IDS }));
    expect(saved.charts[0].symbol).toBe("DHAN:M&M");
    expect(saved.watchlist).toEqual(IDS);
    for (const id of IDS) expect(toOfferedVenue(id)).toBe(id);
  });

  it("keeps bare NSE:/BSE: prefixes unserved, never Dhan", () => {
    expect(isUnservedSymbol("NSE:NIFTY")).toBe(true);
    expect(isUnservedSymbol("BSE:SENSEX")).toBe(true);
    expect(isChartsOnly("NSE:NIFTY")).toBe(false);
    expect(parseSymbol("NSE:RELIANCE").exchange).toBe("nse");
  });

  it("URL-encodes ids in API calls so & and . survive the query string", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response("[]", { status: 200 });
    });
    await fetchKlines("DHAN:M&M", "1d", { limit: 5 });
    await fetchTickers(["DHAN:M&M", "DHAN:RELIANCE.BSE", "BTCUSDT"]);
    await searchSymbols("dhan", "m&m", { assetClass: "stock" });
    const q = (u: string) => new URL(u).searchParams;
    expect(q(urls[0]).get("symbol")).toBe("DHAN:M&M");
    expect(q(urls[0]).get("interval")).toBe("1d");
    expect(q(urls[1]).get("symbols")!.split(",")).toEqual(["DHAN:M&M", "DHAN:RELIANCE.BSE", "BTCUSDT"]);
    expect(q(urls[2]).get("q")).toBe("m&m");
    expect(q(urls[2]).get("exchange")).toBe("dhan");
    expect(q(urls[2]).get("assetClass")).toBe("stock");
  });
});

describe("interval gating", () => {
  it("knows Dhan's intervals before and after the server's list arrives", () => {
    expect(intervalsFor("DHAN:NIFTY")).toEqual(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w", "1M"]);
    for (const iv of ["3m", "30m", "2h", "4h"] as const) expect(supportsInterval("DHAN:NIFTY", iv)).toBe(true);
    expect(supportsInterval("DHAN:NIFTY", "6h")).toBe(false);
    expect(supportsInterval("DHAN:NIFTY", "12h")).toBe(false);
    expect(supportsInterval("DHAN:NIFTY", "3d")).toBe(false);
    expect(supportsInterval("BTCUSDT", "4h")).toBe(true);
    setVenues(venuesFromRows([{ exchange: "dhan", market: "spot", intervals: ["1m", "1d", "bogus"], provider: { prefix: "DHAN" } }]));
    expect(intervalsFor("DHAN:NIFTY")).toEqual(["1m", "1d"]);
  });

  it("falls back to the closest served interval (6h → 4h) and leaves served ones alone", () => {
    expect(fallbackInterval("DHAN:NIFTY", "6h")).toBe("4h");
    expect(fallbackInterval("DHAN:NIFTY", "12h")).toBe("1d");
    for (const iv of ["3m", "30m", "2h", "4h"] as const) expect(fallbackInterval("DHAN:NIFTY", iv)).toBe(iv);
    expect(fallbackInterval("DHAN:NIFTY", "3d")).toBe("1w");
    expect(fallbackInterval("DHAN:NIFTY", "15m")).toBe("15m");
    expect(fallbackInterval("BTCUSDT", "4h")).toBe("4h");
  });
});

describe("refusals: REST errors and socket frames", () => {
  const api = (status: number, code?: string) => new ApiError(status, "x", code ? { code, error: "x" } : undefined);

  it("reads auth_required / broker_not_connected / broker_token_expired and nothing else", () => {
    expect(accessOfError(api(401, "auth_required"))).toBe("auth_required");
    expect(accessOfError(api(403, "broker_not_connected"))).toBe("broker_not_connected");
    expect(accessOfError(api(403, "broker_token_expired"))).toBe("broker_token_expired");
    expect(accessOfError(api(403, "not_entitled"))).toBeNull();
    expect(accessOfError(api(400, "broker_not_connected"))).toBeNull();
    expect(accessOfError(api(500))).toBeNull();
    expect(accessOfError(new TypeError("offline"))).toBeNull();
  });

  it("reads socket error and upstream frames for Indian symbols", () => {
    expect(accessOfFrame({ type: "error", code: "broker_not_connected", channel: "kline", symbol: "DHAN:NIFTY" }, "DHAN:NIFTY")).toBe("broker_not_connected");
    expect(accessOfFrame({ type: "error", code: "subscription_failed", error: "Sign in to use your own Dhan feed" }, "DHAN:NIFTY")).toBe("auth_required");
    expect(accessOfFrame({ type: "error", code: "subscription_failed", error: "Upstream down" }, "DHAN:NIFTY")).toBe("broker_not_connected");
    expect(accessOfFrame({ type: "error", code: "subscription_failed", error: "Sign in" }, "BTCUSDT")).toBeNull();
    expect(accessOfFrame({ type: "upstream", exchange: "dhan", ok: false, blocked: true, error: "stopped" }, "DHAN:NIFTY")).toBe("broker_not_connected");
    expect(accessOfFrame({ type: "upstream", exchange: "dhan", ok: false }, "DHAN:NIFTY")).toBeNull();
    expect(accessOfFrame({ type: "kline" }, "DHAN:NIFTY")).toBeNull();
  });

  it("shows one quiet message, with Sign in only when signed out, and no connect wording", () => {
    expect(unavailableView(false)).toEqual({ text: "Indian market data isn't available right now", signIn: true });
    expect(unavailableView(true)).toEqual({ text: INDIA_UNAVAILABLE, signIn: false });
    expect(INDIA_UNAVAILABLE.toLowerCase()).not.toContain("connect");
  });

  it("finds the Indian symbols a mixed ticker batch silently dropped", () => {
    expect(refusedInBatch(["BTCUSDT", "DHAN:NIFTY", "DHAN:M&M", "ETHUSDT"], [{ symbol: "BTCUSDT" }, { symbol: "DHAN:M&M" }])).toEqual(["DHAN:NIFTY"]);
    expect(refusedInBatch(["BTCUSDT", "ETHUSDT"], [{ symbol: "BTCUSDT" }])).toEqual([]);
  });

  it("parses the read-only status defensively (no connect modes)", () => {
    expect(parseIndiaStatus({ connected: true, mode: "owner", dataPlan: "Active", dataValidity: "2027-06-30", publicFeed: false })).toEqual({
      connected: true,
      mode: "owner",
      dataPlan: "Active",
      dataValidity: "2027-06-30",
      publicFeed: false,
      error: null,
      errorCode: null,
      tokenValidity: null,
    });
    expect(parseIndiaStatus({ connected: true, mode: "owner", error: "Dhan DH-902: x", errorCode: "broker_error", tokenValidity: "01/01/2099 09:00" })).toMatchObject({
      error: "Dhan DH-902: x",
      errorCode: "broker_error",
      tokenValidity: "01/01/2099 09:00",
    });
    expect(parseIndiaStatus({ connected: true, mode: "totp" }).mode).toBeNull();
    expect(parseIndiaStatus(null)).toEqual(NO_INDIA);
    expect(INDIA_DEFAULTS).toContain("DHAN:GIFTNIFTY");
  });
});

describe("India data plan notice", () => {
  const DAY = 86_400_000;
  /** 2027-06-30 00:00 IST. */
  const END = Date.parse("2027-06-29T18:30:00Z");
  const owner = (over: Partial<IndiaStatus> = {}): IndiaStatus => ({ ...NO_INDIA, connected: true, mode: "owner", dataPlan: "Active", dataValidity: "2027-06-30 00:00:00.0", ...over });

  it("shows a notice with 7 days or fewer left, and none with 8 or more", () => {
    expect(indiaNotice(owner(), END - 3 * DAY)?.body).toBe("Your Dhan data plan ends in 3 days. Renew it to keep Indian market data live.");
    expect(indiaNotice(owner(), END - 7 * DAY)).not.toBeNull();
    expect(indiaNotice(owner(), END - 8 * DAY)).toBeNull();
    expect(indiaNotice(owner(), END - 30 * DAY)).toBeNull();
    expect(indiaNotice(owner(), END - DAY / 2)?.body).toContain("1 day.");
  });

  it("shows a notice once the plan has ended", () => {
    expect(indiaNotice(owner(), END)?.title).toBe("Dhan data plan ended");
    expect(indiaNotice(owner(), END + DAY)).not.toBeNull();
  });

  it("reads the date formats Dhan sends, and a date alone as midnight IST", () => {
    expect(indiaNotice(owner({ dataValidity: "30/06/2027 00:00" }), END - 3 * DAY)).not.toBeNull();
    expect(indiaNotice(owner({ dataValidity: "2027-06-30" }), END - 3 * DAY)).not.toBeNull();
    expect(indiaNotice(owner({ dataValidity: "2027-06-30T00:00:00.5" }), END - 8 * DAY)).toBeNull();
    expect(indiaNotice(owner({ dataValidity: "garbage" }), END)).toBeNull();
    expect(indiaNotice(owner({ dataValidity: null }), END)).toBeNull();
  });

  it("is for the owner only", () => {
    expect(indiaNotice(owner({ mode: "public" }), END - DAY)).toBeNull();
    expect(indiaNotice(owner({ mode: null }), END - DAY)).toBeNull();
    expect(indiaNotice(NO_INDIA, END)).toBeNull();
  });

  it("shows a fixed notice for a login problem, even with a healthy plan, never the server text", () => {
    const n = indiaNotice(owner({ error: "Dhan sign-in failed (pin 123456 \u2013 token eyJabc)", errorCode: "broker_error" }), END - 100 * DAY);
    expect(n?.body).toBe("Indian market data may be interrupted. Check the Dhan login on the server.");
    expect(JSON.stringify(n)).not.toContain("123456");
    expect(JSON.stringify(n)).not.toContain("eyJabc");
  });

  it("uses no en or em dashes", () => {
    const all = [
      indiaNotice(owner(), END - 3 * DAY),
      indiaNotice(owner(), END - DAY / 2),
      indiaNotice(owner(), END + DAY),
      indiaNotice(owner({ error: "x" }), END - 100 * DAY),
    ];
    for (const n of all) expect(`${n?.title} ${n?.body}`).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("India search rows", () => {
  it("label listing exchange and type", () => {
    expect(searchRowOf({ symbol: "DHAN:RELIANCE", name: "Reliance Industries", native: "NSE_EQ:2885", assetClass: "stock", calendarId: "XNSE" })).toEqual({
      symbol: "DHAN:RELIANCE",
      name: "Reliance Industries",
      listing: "NSE",
      kind: "Stock",
    });
    expect(searchRowOf({ symbol: "DHAN:RELIANCE.BSE", native: "BSE_EQ:500325", assetClass: "stock" }).listing).toBe("BSE");
    expect(listingOf({ symbol: "DHAN:SENSEX", native: "IDX_I:51", calendarId: "XBOM" })).toBe("BSE");
    expect(listingOf({ symbol: "DHAN:NIFTY", native: "IDX_I:13", calendarId: "XNSE" })).toBe("NSE");
    expect(listingOf({ symbol: "DHAN:GIFTNIFTY", native: "IDX_I:5024", calendarId: "24x7" })).toBe("NSE IX");
    const fut = searchRowOf({ symbol: "DHAN:CRUDEOIL-DEC26-FUT", native: "MCX_COMM:1", assetClass: "commodity" });
    expect(fut).toMatchObject({ listing: "MCX", kind: "Future", name: "CRUDEOIL-DEC26-FUT" });
    expect(searchRowOf({ symbol: "DHAN:NIFTY-DEC26-FUT", native: "NSE_FNO:1", assetClass: "index" }).kind).toBe("Future");
  });
});

describe("charts-only gating", () => {
  it("marks Dhan symbols charts-only from the first paint, and the server's flag after", () => {
    expect(isChartsOnly("DHAN:NIFTY")).toBe(true);
    expect(exchangeInfo("dhan")).toMatchObject({ chartsOnly: true, perUser: true, timezone: "Asia/Kolkata", defaultQuote: "INR" });
    expect(isChartsOnly("BTCUSDT")).toBe(false);
    expect(isChartsOnly("BYBIT:BTCUSDT.P")).toBe(false);
    expect(isChartsOnly("")).toBe(false);
    setVenues(venuesFromRows([{ exchange: "binance", market: "spot" }, { exchange: "dhan", market: "spot", provider: { prefix: "DHAN", chartsOnly: true } }]));
    expect(isChartsOnly("DHAN:M&M")).toBe(true);
    expect(isChartsOnly("BTCUSDT")).toBe(false);
  });

  it("paper trading refuses an Indian symbol and keeps the account currency", () => {
    const acc = newAccount(10_000, 0);
    const r = placeOrder(acc, { symbol: "DHAN:RELIANCE", side: "buy", type: "market", qty: 1 }, 2500, 1);
    expect(r.error).toBe(CHARTS_ONLY_NOTE);
    expect(r.account).toBe(acc);
    expect(accountCurrencyFor("DHAN:RELIANCE")).toBe(accountCurrencyFor("BTCUSDT"));
  });

  it("alerts refuse an Indian symbol on this device and on the server", async () => {
    const saveLocal = vi.fn();
    const createServer = vi.fn();
    const d: AddAlertDeps = { signedIn: true, livePrice: () => null, saveLocal, createServer, onServerError: vi.fn(), newId: () => "x", now: () => 1 };
    await expect(addPriceAlert(d, "DHAN:NIFTY", 25_000, 24_900)).rejects.toThrow(CHARTS_ONLY_NOTE);
    await expect(addPriceAlert({ ...d, signedIn: false }, "DHAN:NIFTY", 25_000, 24_900)).rejects.toThrow(CHARTS_ONLY_NOTE);
    expect(saveLocal).not.toHaveBeenCalled();
    expect(createServer).not.toHaveBeenCalled();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(createServerAlert({ symbol: "DHAN:NIFTY", interval: "1h", conditions: [] } as unknown as Parameters<typeof createServerAlert>[0])).rejects.toThrow(
      CHARTS_ONLY_NOTE,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("live trading never sends an order for an Indian symbol", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(submitOrder({ symbol: "DHAN:RELIANCE", side: "BUY", type: "MARKET", quantity: "1" } as unknown as Parameters<typeof submitOrder>[0])).rejects.toThrow(
      CHARTS_ONLY_NOTE,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the AI analyst says why it won't read an Indian chart", () => {
    expect(AI_CHARTS_ONLY_NOTE).toMatch(/^Not available for Indian market data/);
  });
});

describe("session-aware freshness badge", () => {
  const live = (asOf: number) => ({ feed: "live" as const, delaySec: 0, asOf });
  // Monday 23 Nov 2026: 11:00 IST (open) and 21:30 IST (after the NSE close).
  const open = Date.parse("2026-11-23T05:30:00Z");
  const night = Date.parse("2026-11-23T16:00:00Z");

  it("reads CLOSED for a live NSE/BSE value outside the session, LIVE inside it", () => {
    expect(sessionFeedBadge("DHAN:NIFTY", live(open), open)).toMatchObject({ text: "LIVE", tone: "live" });
    expect(sessionFeedBadge("DHAN:NIFTY", live(night), night)).toMatchObject({ text: "CLOSED", tone: "closed" });
    expect(sessionFeedBadge("DHAN:RELIANCE.BSE", live(night), night).text).toBe("CLOSED");
    // Saturday noon IST.
    const sat = Date.parse("2026-11-28T06:30:00Z");
    expect(sessionFeedBadge("DHAN:RELIANCE", live(sat), sat).text).toBe("CLOSED");
  });

  it("leaves 24x7 markets (crypto, GIFT NIFTY, MCX) as they were", () => {
    expect(sessionFeedBadge("BTCUSDT", live(night), night).text).toBe("LIVE");
    expect(sessionFeedBadge("DHAN:GIFTNIFTY", live(night), night).text).toBe("LIVE");
    expect(sessionFeedBadge("DHAN:CRUDEOIL-DEC26-FUT", live(night), night).text).toBe("LIVE");
    // A delayed value keeps its own label.
    expect(sessionFeedBadge("DHAN:NIFTY", { feed: "delayed", delaySec: 900, asOf: night }, night).text).toBe("DELAYED 15M");
  });

  it("follows the instrument's calendar once loaded", () => {
    expect(calendarIdOf("DHAN:NIFTY-DEC26-FUT")).toBe("24x7");
    rememberInstruments([{ id: "DHAN:NIFTY-DEC26-FUT", baseAsset: "NIFTY", quoteAsset: "INR", assetClass: "index", calendarId: "XNSE" }]);
    expect(calendarIdOf("DHAN:NIFTY-DEC26-FUT")).toBe("XNSE");
    expect(sessionFeedBadge("DHAN:NIFTY-DEC26-FUT", live(night), night).text).toBe("CLOSED");
    expect(calendarIdOf("DHAN:NIFTY")).toBe("XNSE");
    expect(calendarIdOf("BTCUSDT")).toBe("24x7");
  });
});

