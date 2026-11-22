import { describe, expect, it } from "vitest";
import { createSecretBox } from "../security/secretBox.js";
import { formatDec, parseDec, roundToStep } from "./decimal.js";
import { fromBinance } from "./errors.js";
import { normalizeOrder, parseRules, type RawSymbolInfo } from "./filters.js";
import { sign, signedQuery, toQuery } from "./signing.js";

describe("signing", () => {
  // The worked example from Binance's SIGNED endpoint documentation.
  const secret = "NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j";
  const query = "symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559";

  it("matches the documented HMAC-SHA256 signature", () => {
    expect(sign(query, secret)).toBe("c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71");
  });

  it("appends recvWindow, timestamp and signature in order", () => {
    const params = { symbol: "LTCBTC", side: "BUY", type: "LIMIT", timeInForce: "GTC", quantity: "1", price: "0.1", stopPrice: undefined };
    expect(signedQuery(params, secret, 1499827319559, 5000)).toBe(`${query}&signature=c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71`);
  });

  it("skips undefined values and encodes the rest", () => {
    expect(toQuery({ a: "x y", b: undefined, c: 1, d: true })).toBe("a=x%20y&c=1&d=true");
  });
});

describe("decimal", () => {
  it("round-trips without float error", () => {
    expect(formatDec(parseDec("0.1") + parseDec("0.2"))).toBe("0.3");
    expect(formatDec(parseDec("00012.50000"))).toBe("12.5");
    expect(formatDec(parseDec("3"))).toBe("3");
  });

  it("rounds to a step", () => {
    const step = parseDec("0.01");
    expect(formatDec(roundToStep(parseDec("1.239"), step, "floor"))).toBe("1.23");
    expect(formatDec(roundToStep(parseDec("1.231"), step, "ceil"))).toBe("1.24");
    expect(formatDec(roundToStep(parseDec("1.235"), step, "nearest"))).toBe("1.24");
    expect(formatDec(roundToStep(parseDec("1.234"), step, "nearest"))).toBe("1.23");
    expect(formatDec(roundToStep(parseDec("1.23"), step, "ceil"))).toBe("1.23");
    expect(formatDec(roundToStep(parseDec("1.239"), 0n, "floor"))).toBe("1.239");
  });
});

const BTCUSDT: RawSymbolInfo = {
  symbol: "BTCUSDT",
  status: "TRADING",
  baseAsset: "BTC",
  quoteAsset: "USDT",
  orderTypes: ["LIMIT", "LIMIT_MAKER", "MARKET", "STOP_LOSS_LIMIT", "TAKE_PROFIT_LIMIT"],
  filters: [
    { filterType: "PRICE_FILTER", minPrice: "0.01000000", maxPrice: "1000000.00000000", tickSize: "0.01000000" },
    { filterType: "LOT_SIZE", minQty: "0.00001000", maxQty: "9000.00000000", stepSize: "0.00001000" },
    { filterType: "MARKET_LOT_SIZE", minQty: "0.00000000", maxQty: "100.00000000", stepSize: "0.00000000" },
    { filterType: "NOTIONAL", minNotional: "5.00000000", applyMinToMarket: true, maxNotional: "9000000.00000000", applyMaxToMarket: false, avgPriceMins: 5 },
  ],
};

describe("filters", () => {
  const rules = parseRules(BTCUSDT);

  it("parses exchangeInfo filters", () => {
    expect(rules).toMatchObject({ tickSize: "0.01000000", stepSize: "0.00001000", minNotional: "5.00000000", notionalMarketMin: true, marketStepSize: "0.00000000" });
  });

  it("floors quantity to the step and rounds price to the safer tick", () => {
    const buy = normalizeOrder({ side: "BUY", kind: "limit", quantity: "0.0012345", price: "65000.129" }, rules, "65010");
    expect(buy).toEqual({ ok: true, order: { type: "LIMIT", quantity: "0.00123", price: "65000.12", stopPrice: undefined, notional: "79.9501476" } });
    const sell = normalizeOrder({ side: "SELL", kind: "limit", quantity: "0.001", price: "65000.121" }, rules, "65010");
    expect(sell.ok && sell.order.price).toBe("65000.13");
  });

  it("rejects orders under the minimums", () => {
    expect(normalizeOrder({ side: "BUY", kind: "limit", quantity: "0.000001", price: "65000" }, rules, "65000")).toMatchObject({ ok: false, field: "quantity", error: expect.stringContaining("Minimum quantity") });
    expect(normalizeOrder({ side: "BUY", kind: "limit", quantity: "0.00005", price: "65000" }, rules, "65000")).toMatchObject({ ok: false, error: expect.stringContaining("at least 5") });
    expect(normalizeOrder({ side: "BUY", kind: "limit", quantity: "0.001", price: "0.001" }, rules, "65000")).toMatchObject({ ok: false, field: "price" });
  });

  it("uses the last price for market notional and LOT_SIZE when MARKET_LOT_SIZE is disabled", () => {
    const r = normalizeOrder({ side: "BUY", kind: "market", quantity: "0.0001234" }, rules, "60000");
    expect(r).toMatchObject({ ok: true, order: { type: "MARKET", quantity: "0.00012", notional: "7.2" } });
    expect(normalizeOrder({ side: "BUY", kind: "market", quantity: "0.00005" }, rules, "60000").ok).toBe(false);
  });

  it("picks the stop-limit flavour from the stop's side of the market", () => {
    const stopBuy = normalizeOrder({ side: "BUY", kind: "stop_limit", quantity: "0.001", price: "66100", stopPrice: "66000" }, rules, "65000");
    expect(stopBuy.ok && stopBuy.order.type).toBe("STOP_LOSS_LIMIT");
    const dipBuy = normalizeOrder({ side: "BUY", kind: "stop_limit", quantity: "0.001", price: "64000", stopPrice: "64100" }, rules, "65000");
    expect(dipBuy.ok && dipBuy.order.type).toBe("TAKE_PROFIT_LIMIT");
    const stopSell = normalizeOrder({ side: "SELL", kind: "stop_limit", quantity: "0.001", price: "63900", stopPrice: "64000" }, rules, "65000");
    expect(stopSell.ok && stopSell.order.type).toBe("STOP_LOSS_LIMIT");
  });

  it("refuses symbols that aren't trading", () => {
    expect(normalizeOrder({ side: "BUY", kind: "market", quantity: "1" }, { ...rules, status: "BREAK" }, "1")).toMatchObject({ ok: false, field: "symbol" });
  });
});

describe("encryption", () => {
  const box = createSecretBox("k".repeat(32))!;

  it("refuses a missing or short secret", () => {
    expect(createSecretBox(undefined)).toBeNull();
    expect(createSecretBox("short")).toBeNull();
  });

  it("round-trips and never stores the plaintext", () => {
    const sealed = box.seal("my-api-secret", "user1|binance|testnet|secret");
    expect(sealed).not.toContain("my-api-secret");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(box.open(sealed, "user1|binance|testnet|secret")).toBe("my-api-secret");
  });

  it("uses a fresh IV per encryption", () => {
    expect(box.seal("same", "ctx")).not.toBe(box.seal("same", "ctx"));
  });

  it("fails on another context, another key or tampering", () => {
    const sealed = box.seal("secret", "user1");
    expect(() => box.open(sealed, "user2")).toThrow();
    expect(() => createSecretBox("x".repeat(32))!.open(sealed, "user1")).toThrow();
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => box.open(parts.join("."), "user1")).toThrow();
  });
});

describe("error mapping", () => {
  it("classifies exchange errors", () => {
    expect(fromBinance(400, { code: -2010, msg: "Account has insufficient balance for requested action." })).toMatchObject({ kind: "rejected", message: "Insufficient balance for this order" });
    expect(fromBinance(401, { code: -2015, msg: "Invalid API-key, IP, or permissions for action." })).toMatchObject({ kind: "auth" });
    expect(fromBinance(429, { code: -1003, msg: "Too many requests" }, 30)).toMatchObject({ kind: "rate_limit", retryAfterMs: 30_000 });
    expect(fromBinance(503, undefined)).toMatchObject({ kind: "unknown" });
    expect(fromBinance(409, { code: -2021, msg: "Order cancel-replace partially failed.", data: { cancelResult: "SUCCESS", newOrderResult: "FAILURE", newOrderResponse: { code: -2010, msg: "Order would immediately match and take." } } }).message).toContain("original order was cancelled");
  });
});
