import { describe, expect, it } from "vitest";
import { parseClientMessage, parseSocketChannelMessage } from "./protocol.js";
import { TokenBucket } from "./tokenBucket.js";

describe("parseClientMessage", () => {
  it("accepts well-formed sub/unsub frames", () => {
    expect(parseClientMessage('{"op":"sub","channel":"kline","symbol":"BTCUSDT","interval":"1h"}')).toEqual({
      op: "sub",
      channel: "kline",
      symbol: "BTCUSDT",
      interval: "1h",
    });
    expect(parseClientMessage('{"op":"unsub","channel":"depth","symbol":"ETHUSDT","extra":1}')).toEqual({
      op: "unsub",
      channel: "depth",
      symbol: "ETHUSDT",
    });
    expect(parseClientMessage('{"op":"sub","channel":"ticker","symbol":"OKX:ETHUSDT.P"}')).toEqual({
      op: "sub",
      channel: "ticker",
      symbol: "OKX:ETHUSDT.P",
    });
    expect(parseClientMessage('{"op":"sub","channel":"depth","symbol":"BTCUSDT","exchange":"bybit","market":"perp"}')).toEqual({
      op: "sub",
      channel: "depth",
      symbol: "BTCUSDT",
      exchange: "bybit",
      market: "perp",
    });
  });

  it.each([
    ["not JSON", "nope"],
    ["an array", "[1,2]"],
    ["null", "null"],
    ["an unknown op", '{"op":"publish","channel":"ticker","symbol":"BTCUSDT"}'],
    ["an unknown channel", '{"op":"sub","channel":"orders","symbol":"BTCUSDT"}'],
    ["a lowercase symbol", '{"op":"sub","channel":"ticker","symbol":"btcusdt"}'],
    ["a symbol with path characters", '{"op":"sub","channel":"ticker","symbol":"BTC/../X"}'],
    ["a kline without interval", '{"op":"sub","channel":"kline","symbol":"BTCUSDT"}'],
    ["a kline with a bad interval", '{"op":"sub","channel":"kline","symbol":"BTCUSDT","interval":"7m"}'],
    ["a non-string exchange", '{"op":"sub","channel":"ticker","symbol":"BTCUSDT","exchange":1}'],
    ["a prototype key as channel", '{"op":"sub","channel":"__proto__","symbol":"BTCUSDT"}'],
  ])("rejects %s", (_label, raw) => expect(parseClientMessage(raw)).toBeNull());
});

describe("parseSocketChannelMessage", () => {
  const channels = new Map([["execution", null]]);
  it("accepts op + a registered channel without a symbol", () => {
    expect(parseSocketChannelMessage('{"op":"sub","channel":"execution"}', channels)).toEqual({ op: "sub", channel: "execution" });
    expect(parseSocketChannelMessage('{"op":"unsub","channel":"execution"}', channels)).toEqual({ op: "unsub", channel: "execution" });
  });
  it("rejects unknown channels, bad ops and malformed JSON", () => {
    expect(parseSocketChannelMessage('{"op":"sub","channel":"kline","symbol":"BTCUSDT"}', channels)).toBeNull();
    expect(parseSocketChannelMessage('{"op":"join","channel":"execution"}', channels)).toBeNull();
    expect(parseSocketChannelMessage("[]", channels)).toBeNull();
    expect(parseSocketChannelMessage("{", channels)).toBeNull();
  });
});

describe("TokenBucket", () => {
  it("allows a burst, then refills over time", () => {
    let now = 0;
    const bucket = new TokenBucket(3, 2, () => now);
    expect([bucket.take(), bucket.take(), bucket.take(), bucket.take()]).toEqual([true, true, true, false]);
    now = 500;
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
    now = 60_000;
    expect([bucket.take(), bucket.take(), bucket.take(), bucket.take()]).toEqual([true, true, true, false]);
  });
});
