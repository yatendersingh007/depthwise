/**
 * Dhan live market feed (v2) binary packets. Little-endian; a WebSocket frame may hold several
 * packets back to back, each starting with an 8-byte header:
 *   byte 0 response code (u8), bytes 1-2 message length (i16), byte 3 exchange segment (u8),
 *   bytes 4-7 security id (i32).
 * Layouts were checked against the live feed (see docs/DEVELOPMENT_LOG.md, Dhan section).
 */

/** Exchange segment names and their numeric codes in packets (Dhan annexure). */
export const SEGMENTS = {
  IDX_I: 0,
  NSE_EQ: 1,
  NSE_FNO: 2,
  NSE_CURRENCY: 3,
  BSE_EQ: 4,
  MCX_COMM: 5,
  BSE_CURRENCY: 7,
  BSE_FNO: 8,
} as const;
export type Segment = keyof typeof SEGMENTS;

const SEGMENT_BY_CODE = new Map<number, Segment>(Object.entries(SEGMENTS).map(([k, v]) => [v, k as Segment]));
export const segmentOf = (code: number): Segment | null => SEGMENT_BY_CODE.get(code) ?? null;
export const isSegment = (v: unknown): v is Segment => typeof v === "string" && Object.hasOwn(SEGMENTS, v);

/** Response codes. */
export const CODES = { ticker: 2, quote: 4, oi: 5, prevClose: 6, full: 8, disconnect: 50 } as const;
/** Full size of each known packet, header included. */
const SIZE: Readonly<Record<number, number>> = { 2: 16, 4: 50, 5: 12, 6: 16, 8: 162, 50: 10 };
const HEADER = 8;

/** Request codes of subscribe / unsubscribe messages. */
export const REQUEST = { ticker: 15, unsubTicker: 16, quote: 17, unsubQuote: 18, full: 21, unsubFull: 22 } as const;

interface Head {
  segment: Segment | null;
  securityId: string;
}

export interface QuoteFields {
  ltp: number;
  /** Last traded quantity. */
  ltq: number;
  /** Last trade time as sent (epoch seconds; unreliable, live bars use the receive time). */
  ltt: number;
  /** Average traded price. */
  atp: number;
  /** Cumulative volume of the day. */
  volume: number;
  totalSellQty: number;
  totalBuyQty: number;
  /** Day OHLC; 0 = not sent (e.g. GIFT NIFTY sends only the LTP). */
  dayOpen: number;
  dayClose: number;
  dayHigh: number;
  dayLow: number;
}

export interface DepthLevel {
  bidQty: number;
  askQty: number;
  bidOrders: number;
  askOrders: number;
  bidPrice: number;
  askPrice: number;
}

export type Packet =
  | (Head & { kind: "ticker"; ltp: number; ltt: number })
  | (Head & { kind: "quote" } & QuoteFields)
  | (Head & { kind: "oi"; oi: number })
  | (Head & { kind: "prevClose"; prevClose: number; prevOi: number })
  | (Head & { kind: "full"; oi: number; oiHigh: number; oiLow: number; depth: DepthLevel[] } & QuoteFields)
  | (Head & { kind: "disconnect"; reason: number })
  | (Head & { kind: "unknown"; code: number });

/**
 * A float32 price rounded to paise (float32 keeps ~7 digits, so 24350.05 arrives as 24350.0508);
 * 0 for NaN/Infinity, so a garbled field never becomes a price. Currency pairs (4-decimal ticks) are
 * not served.
 */
const f32 = (b: Buffer, at: number) => {
  const v = b.readFloatLE(at);
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
};
const u32 = (b: Buffer, at: number) => b.readUInt32LE(at);

/** Splits one frame into its packets by each header's length field. */
export function splitFrame(frame: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let at = 0;
  while (frame.length - at >= HEADER) {
    const code = frame.readUInt8(at);
    const declared = frame.readInt16LE(at + 1);
    const known = SIZE[code];
    // The length field covers the whole packet; tolerate a header-less count for a known code.
    let len = known !== undefined && declared === known - HEADER ? known : declared;
    if (len < HEADER || at + len > frame.length) len = known ?? 0;
    if (len < HEADER || at + len > frame.length) break;
    out.push(frame.subarray(at, at + len));
    at += len;
  }
  return out;
}

function quoteFields(b: Buffer): QuoteFields {
  return {
    ltp: f32(b, 8),
    ltq: b.readUInt16LE(12),
    ltt: b.readInt32LE(14),
    atp: f32(b, 18),
    volume: u32(b, 22),
    totalSellQty: u32(b, 26),
    totalBuyQty: u32(b, 30),
    dayOpen: 0,
    dayClose: 0,
    dayHigh: 0,
    dayLow: 0,
  };
}

/** Decodes one packet (as split by splitFrame). Short or unknown packets come back as "unknown". */
export function decodePacket(b: Buffer): Packet {
  const code = b.readUInt8(0);
  const head: Head = { segment: segmentOf(b.readUInt8(3)), securityId: String(b.readInt32LE(4)) };
  const need = SIZE[code];
  if (need === undefined || b.length < need) return { ...head, kind: "unknown", code };
  switch (code) {
    case CODES.ticker:
      return { ...head, kind: "ticker", ltp: f32(b, 8), ltt: b.readInt32LE(12) };
    case CODES.quote:
      return { ...head, kind: "quote", ...quoteFields(b), dayOpen: f32(b, 34), dayClose: f32(b, 38), dayHigh: f32(b, 42), dayLow: f32(b, 46) };
    case CODES.oi:
      return { ...head, kind: "oi", oi: u32(b, 8) };
    case CODES.prevClose:
      return { ...head, kind: "prevClose", prevClose: f32(b, 8), prevOi: u32(b, 12) };
    case CODES.full: {
      const depth: DepthLevel[] = [];
      for (let i = 0; i < 5; i++) {
        const at = 62 + i * 20;
        depth.push({
          bidQty: u32(b, at),
          askQty: u32(b, at + 4),
          bidOrders: b.readUInt16LE(at + 8),
          askOrders: b.readUInt16LE(at + 10),
          bidPrice: f32(b, at + 12),
          askPrice: f32(b, at + 16),
        });
      }
      return {
        ...head,
        kind: "full",
        ...quoteFields(b),
        oi: u32(b, 34),
        oiHigh: u32(b, 38),
        oiLow: u32(b, 42),
        dayOpen: f32(b, 46),
        dayClose: f32(b, 50),
        dayHigh: f32(b, 54),
        dayLow: f32(b, 58),
        depth,
      };
    }
    case CODES.disconnect:
      return { ...head, kind: "disconnect", reason: b.readInt16LE(8) };
    default:
      return { ...head, kind: "unknown", code };
  }
}

/** Every packet in a frame, in order. */
export const decodeFrame = (frame: Buffer): Packet[] => splitFrame(frame).map(decodePacket);

/** Disconnect reasons that mean the access token is no longer good (sign in again, then reconnect). */
export const AUTH_DISCONNECTS: ReadonlySet<number> = new Set([807, 808, 809]);
