import { describe, expect, it } from "vitest";
import type { Candle, StreamMessage } from "../../exchanges/types.js";
import { TEST_INSTRUMENTS } from "../../test/dhanFakes.js";
import { disconnectPacket, fullPacket, prevClosePacket, quotePacket, tickerPacket } from "../../test/dhanPackets.js";
import { BarBuilder, createDhanFeed } from "./feed.js";
import type { DhanInstrument } from "./instruments.js";
import { SEGMENTS } from "./packets.js";

/** 2026-11-23 10:00:20 IST. */
const NOW = Date.parse("2026-11-23T04:30:20Z");

function feed(
  list: DhanInstrument[] = TEST_INSTRUMENTS,
  seed: (i: DhanInstrument, iv: string) => Promise<Candle | null> = async () => null,
  prevClose?: (i: DhanInstrument) => Promise<number | null>,
) {
  let t = NOW;
  const disconnects: number[] = [];
  const bySymbol = new Map(list.map((i) => [i.symbol, i]));
  const bySec = new Map(list.map((i) => [`${i.segment}:${i.securityId}`, i]));
  const p = createDhanFeed({
    name: "Dhan feed test",
    endpoint: async () => "wss://api-feed.dhan.co?version=2&token=T&clientId=C&authType=2",
    bySymbol: (s) => bySymbol.get(s),
    bySecurity: (seg, id) => bySec.get(`${seg}:${id}`),
    seed,
    prevClose,
    onDisconnect: (r) => disconnects.push(r),
    now: () => t,
  });
  return { p, disconnects, at: (ms: number) => (t = ms) };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const klines = (msgs: StreamMessage[]) => msgs.filter((m): m is Extract<StreamMessage, { type: "kline" }> => m.type === "kline");

describe("Dhan feed protocol", () => {
  it("subscribes quote mode for tickers and klines, full mode for books, and unsubscribes when the last topic goes", () => {
    const { p } = feed();
    const frames = p.subscribe(["t|NIFTY", "k|NIFTY|1m", "d|RELIANCE"], 1).map((f) => JSON.parse(f));
    expect(frames).toEqual([
      { RequestCode: 17, InstrumentCount: 1, InstrumentList: [{ ExchangeSegment: "IDX_I", SecurityId: "13" }] },
      { RequestCode: 21, InstrumentCount: 1, InstrumentList: [{ ExchangeSegment: "NSE_EQ", SecurityId: "2885" }] },
    ]);
    expect(p.unsubscribe(["t|NIFTY"], 2)).toEqual([]); // the kline still needs quotes
    expect(p.unsubscribe(["k|NIFTY|1m"], 3).map((f) => JSON.parse(f))).toEqual([{ RequestCode: 18, InstrumentCount: 1, InstrumentList: [{ ExchangeSegment: "IDX_I", SecurityId: "13" }] }]);
    expect(p.unsubscribe(["d|RELIANCE"], 4).map((f) => JSON.parse(f).RequestCode)).toEqual([22]);
  });

  it("sends at most 100 instruments per subscribe message", () => {
    const many: DhanInstrument[] = Array.from({ length: 150 }, (_, i) => ({ ...TEST_INSTRUMENTS[2], symbol: `S${i}`, securityId: String(1000 + i) }));
    const { p } = feed(many);
    const frames = p.subscribe(many.map((i) => `t|${i.symbol}`), 1).map((f) => JSON.parse(f));
    expect(frames.map((f) => f.InstrumentCount)).toEqual([100, 50]);
  });

  it("turns quote packets into tickers, treating zero day OHLC as missing (GIFT NIFTY)", () => {
    const { p } = feed();
    p.subscribe(["t|GIFTNIFTY", "t|NIFTY"], 1);
    const frame = Buffer.concat([
      prevClosePacket(SEGMENTS.IDX_I, 5024, 24000),
      quotePacket(SEGMENTS.IDX_I, 5024, { ltp: 24240 }),
      quotePacket(SEGMENTS.IDX_I, 13, { ltp: 24100, open: 24050, high: 24150, low: 24000 }),
      quotePacket(SEGMENTS.IDX_I, 25, { ltp: 1 }), // not subscribed: ignored
    ]);
    const msgs = p.parseBinary!(frame);
    expect(msgs).toEqual([
      { type: "ticker", stream: "t|GIFTNIFTY", ticker: { symbol: "GIFTNIFTY", price: 24240, open: 24000, high: 24240, low: 24000, changePct: 1, quoteVolume: 0 } },
      { type: "ticker", stream: "t|NIFTY", ticker: { symbol: "NIFTY", price: 24100, open: 24050, high: 24150, low: 24000, changePct: 0, quoteVolume: 0 } },
    ]);
  });

  it("builds live bars from quotes, merged with the REST bar in progress, with volume from the day-volume delta", async () => {
    const minute = Math.floor(NOW / 60_000) * 60; // 10:00 IST bar
    const seedBar: Candle = { time: minute, open: 1440, high: 1452, low: 1438, close: 1450, volume: 500 };
    const { p, at } = feed(TEST_INSTRUMENTS, async (_i, iv) => (iv === "1m" ? seedBar : null));
    p.subscribe(["k|RELIANCE|1m"], 1);
    // Before the seed answers nothing is sent (a partial bar would overwrite the chart's real one).
    expect(klines(p.parseBinary!(quotePacket(SEGMENTS.NSE_EQ, 2885, { ltp: 1451, volume: 10_000 })))).toEqual([]);
    await settle();
    let k = klines(p.parseBinary!(quotePacket(SEGMENTS.NSE_EQ, 2885, { ltp: 1455, volume: 10_040 })));
    expect(k).toEqual([{ type: "kline", stream: "k|RELIANCE|1m", symbol: "RELIANCE", interval: "1m", candle: { time: minute, open: 1440, high: 1455, low: 1438, close: 1455, volume: 540 }, closed: false }]);
    // Next minute (server receive time decides): the old bar closes, a new one opens.
    at(NOW + 45_000);
    k = klines(p.parseBinary!(quotePacket(SEGMENTS.NSE_EQ, 2885, { ltp: 1449, volume: 10_100 })));
    expect(k.map((m) => [m.closed, m.candle])).toEqual([
      [true, { time: minute, open: 1440, high: 1455, low: 1438, close: 1455, volume: 540 }],
      [false, { time: minute + 60, open: 1449, high: 1449, low: 1449, close: 1449, volume: 60 }],
    ]);
  });

  it("aligns hourly bars with the session (09:15, 10:15 IST) and daily bars with IST midnight", () => {
    const h = new BarBuilder("1h", 1704080700);
    expect(new Date(h.bucket(NOW / 1000) * 1000).toISOString()).toBe("2026-11-23T03:45:00.000Z"); // 09:15 IST
    const d = new BarBuilder("1d", 0);
    expect(new Date(d.bucket(NOW / 1000) * 1000).toISOString()).toBe("2026-11-22T18:30:00.000Z"); // 00:00 IST
    const w = new BarBuilder("1w", 0);
    expect(new Date(w.bucket(NOW / 1000) * 1000).toISOString()).toBe("2026-11-22T18:30:00.000Z"); // Monday 23 Nov
    const m = new BarBuilder("1M", 0);
    expect(new Date(m.bucket(NOW / 1000) * 1000).toISOString()).toBe("2026-10-31T18:30:00.000Z"); // 1 Nov IST
  });

  it("sends the 5-level book from full packets and reports disconnect codes", () => {
    const { p, disconnects } = feed();
    p.subscribe(["d|RELIANCE"], 1);
    const levels = [
      { bidQty: 10, askQty: 20, bidOrders: 1, askOrders: 2, bidPrice: 1450, askPrice: 1450.1 },
      { bidQty: 11, askQty: 0, bidOrders: 1, askOrders: 0, bidPrice: 1449.9, askPrice: 0 },
    ];
    const msgs = p.parseBinary!(Buffer.concat([fullPacket(SEGMENTS.NSE_EQ, 2885, 1450.05, 9, levels), disconnectPacket(807)]));
    expect(msgs).toEqual([{ type: "depth", stream: "d|RELIANCE", symbol: "RELIANCE", bids: [[1450, 10], [1449.9, 11]], asks: [[1450.1, 20]] }]);
    expect(disconnects).toEqual([807]);
  });

  it("forgets topic state on reset and ignores ticker-only packets for books", () => {
    const { p } = feed();
    p.subscribe(["t|NIFTY"], 1);
    p.reset!();
    expect(p.parseBinary!(tickerPacket(SEGMENTS.IDX_I, 13, 24000, 0))).toEqual([]);
    expect(p.subscribe(["t|NIFTY"], 2)).toHaveLength(1);
    expect(p.parseBinary!(tickerPacket(SEGMENTS.IDX_I, 13, 24000, 0))).toHaveLength(1);
  });

  it("seeds the previous close for instruments Dhan sends no prev-close packet for (indices in quote mode)", async () => {
    const asked: string[] = [];
    const { p } = feed(TEST_INSTRUMENTS, async () => null, async (i) => (asked.push(i.symbol), i.symbol === "NIFTY" ? 24000 : 1377.5));
    p.subscribe(["t|NIFTY", "k|NIFTY|1d", "t|RELIANCE"], 1);
    await settle();
    // One read per instrument, however many topics it has.
    expect(asked).toEqual(["NIFTY", "RELIANCE"]);
    const [nifty] = p.parseBinary!(quotePacket(SEGMENTS.IDX_I, 13, { ltp: 24240 })) as Extract<StreamMessage, { type: "ticker" }>[];
    expect(nifty.ticker.changePct).toBeCloseTo(1, 10);
    // A prev-close packet from Dhan wins over the seed.
    const msgs = p.parseBinary!(Buffer.concat([prevClosePacket(SEGMENTS.NSE_EQ, 2885, 1400), quotePacket(SEGMENTS.NSE_EQ, 2885, { ltp: 1351 })]));
    const rel = msgs.find((m) => m.type === "ticker") as Extract<StreamMessage, { type: "ticker" }>;
    expect(rel.ticker.changePct).toBeCloseTo(((1351 - 1400) / 1400) * 100, 10);
  });
});
