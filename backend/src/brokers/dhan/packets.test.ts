import { describe, expect, it } from "vitest";
import { disconnectPacket, fullPacket, prevClosePacket, quotePacket, tickerPacket } from "../../test/dhanPackets.js";
import { decodeFrame, decodePacket, SEGMENTS, splitFrame } from "./packets.js";

describe("Dhan feed packets", () => {
  it("decodes a ticker packet (LTP f32@8, LTT i32@12)", () => {
    expect(decodePacket(tickerPacket(SEGMENTS.IDX_I, 13, 24350.05, 1795152600))).toEqual({
      kind: "ticker",
      segment: "IDX_I",
      securityId: "13",
      ltp: 24350.05,
      ltt: 1795152600,
    });
  });

  it("decodes a quote packet with every field at its offset", () => {
    const p = decodePacket(quotePacket(SEGMENTS.NSE_EQ, 2885, { ltp: 1450.1, ltq: 25, ltt: 99, atp: 1449.5, volume: 3_500_000_000, sell: 1200, buy: 3400, open: 1440, close: 1430.2, high: 1460, low: 1438.75 }));
    expect(p).toEqual({
      kind: "quote",
      segment: "NSE_EQ",
      securityId: "2885",
      ltp: 1450.1,
      ltq: 25,
      ltt: 99,
      atp: 1449.5,
      volume: 3_500_000_000, // beyond i32: read unsigned
      totalSellQty: 1200,
      totalBuyQty: 3400,
      dayOpen: 1440,
      dayClose: 1430.2,
      dayHigh: 1460,
      dayLow: 1438.75,
    });
  });

  it("decodes previous close, full (5 depth levels) and disconnect packets", () => {
    expect(decodePacket(prevClosePacket(SEGMENTS.IDX_I, 25, 51234.5, 7))).toMatchObject({ kind: "prevClose", securityId: "25", prevClose: 51234.5, prevOi: 7 });
    const levels = [0, 1, 2, 3, 4].map((i) => ({ bidQty: 10 + i, askQty: 20 + i, bidOrders: i + 1, askOrders: i + 2, bidPrice: 100 - i * 0.05, askPrice: 100.05 + i * 0.05 }));
    const full = decodePacket(fullPacket(SEGMENTS.NSE_FNO, 58875, 100, 777, levels));
    expect(full).toMatchObject({ kind: "full", segment: "NSE_FNO", securityId: "58875", ltp: 100, ltq: 3, volume: 777, totalSellQty: 111, totalBuyQty: 222, oi: 5000, oiHigh: 5100, oiLow: 4900, dayOpen: 90, dayClose: 80, dayHigh: 110, dayLow: 85 });
    expect(full.kind === "full" && full.depth).toEqual(levels.map((l) => ({ ...l, bidPrice: Math.round(l.bidPrice * 100) / 100, askPrice: Math.round(l.askPrice * 100) / 100 })));
    expect(decodePacket(disconnectPacket(807))).toMatchObject({ kind: "disconnect", reason: 807 });
  });

  it("reads zero day OHLC as zero (GIFT NIFTY quotes carry only the LTP)", () => {
    expect(decodePacket(quotePacket(SEGMENTS.IDX_I, 5024, { ltp: 24500 }))).toMatchObject({ ltp: 24500, dayOpen: 0, dayHigh: 0, dayLow: 0, volume: 0 });
  });

  it("splits a frame holding several packets by their length fields", () => {
    const frame = Buffer.concat([
      prevClosePacket(SEGMENTS.IDX_I, 13, 24000),
      quotePacket(SEGMENTS.NSE_EQ, 2885, { ltp: 1450 }),
      tickerPacket(SEGMENTS.IDX_I, 25, 51000, 1),
      fullPacket(SEGMENTS.NSE_FNO, 1, 10, 1, []),
    ]);
    expect(splitFrame(frame).map((p) => p.length)).toEqual([16, 50, 16, 162]);
    expect(decodeFrame(frame).map((p) => p.kind)).toEqual(["prevClose", "quote", "ticker", "full"]);
  });

  it("walks unknown packet codes by their length and stops at a truncated tail", () => {
    const unknown = Buffer.alloc(12);
    unknown.writeUInt8(99, 0);
    unknown.writeInt16LE(12, 1);
    const frame = Buffer.concat([unknown, tickerPacket(SEGMENTS.IDX_I, 13, 1, 1), tickerPacket(SEGMENTS.IDX_I, 25, 2, 2).subarray(0, 10)]);
    expect(decodeFrame(frame).map((p) => p.kind)).toEqual(["unknown", "ticker"]);
  });

  it("uses the known size when a length field counts only the payload", () => {
    const t = tickerPacket(SEGMENTS.IDX_I, 13, 5, 5);
    t.writeInt16LE(8, 1);
    expect(decodeFrame(Buffer.concat([t, t])).map((p) => p.kind)).toEqual(["ticker", "ticker"]);
  });
});
