/** Dhan live-feed packet builders for tests, with the exact layouts verified against the live feed (little-endian). */

function header(b: Buffer, code: number, segment: number, securityId: number) {
  b.writeUInt8(code, 0);
  b.writeInt16LE(b.length, 1);
  b.writeUInt8(segment, 3);
  b.writeInt32LE(securityId, 4);
  return b;
}

export function tickerPacket(segment: number, id: number, ltp: number, ltt: number) {
  const b = header(Buffer.alloc(16), 2, segment, id);
  b.writeFloatLE(ltp, 8);
  b.writeInt32LE(ltt, 12);
  return b;
}

export function quotePacket(segment: number, id: number, f: { ltp: number; ltq?: number; ltt?: number; atp?: number; volume?: number; sell?: number; buy?: number; open?: number; close?: number; high?: number; low?: number }) {
  const b = header(Buffer.alloc(50), 4, segment, id);
  b.writeFloatLE(f.ltp, 8);
  b.writeUInt16LE(f.ltq ?? 0, 12);
  b.writeInt32LE(f.ltt ?? 0, 14);
  b.writeFloatLE(f.atp ?? 0, 18);
  b.writeUInt32LE(f.volume ?? 0, 22);
  b.writeUInt32LE(f.sell ?? 0, 26);
  b.writeUInt32LE(f.buy ?? 0, 30);
  b.writeFloatLE(f.open ?? 0, 34);
  b.writeFloatLE(f.close ?? 0, 38);
  b.writeFloatLE(f.high ?? 0, 42);
  b.writeFloatLE(f.low ?? 0, 46);
  return b;
}

export function prevClosePacket(segment: number, id: number, prevClose: number, prevOi = 0) {
  const b = header(Buffer.alloc(16), 6, segment, id);
  b.writeFloatLE(prevClose, 8);
  b.writeUInt32LE(prevOi, 12);
  return b;
}

export function fullPacket(segment: number, id: number, ltp: number, volume: number, levels: { bidQty: number; askQty: number; bidOrders: number; askOrders: number; bidPrice: number; askPrice: number }[]) {
  const b = header(Buffer.alloc(162), 8, segment, id);
  b.writeFloatLE(ltp, 8);
  b.writeUInt16LE(3, 12);
  b.writeInt32LE(1700000000, 14);
  b.writeFloatLE(ltp - 1, 18);
  b.writeUInt32LE(volume, 22);
  b.writeUInt32LE(111, 26);
  b.writeUInt32LE(222, 30);
  b.writeUInt32LE(5000, 34); // OI
  b.writeUInt32LE(5100, 38);
  b.writeUInt32LE(4900, 42);
  b.writeFloatLE(ltp - 10, 46); // open
  b.writeFloatLE(ltp - 20, 50); // close
  b.writeFloatLE(ltp + 10, 54); // high
  b.writeFloatLE(ltp - 15, 58); // low
  levels.forEach((l, i) => {
    const at = 62 + i * 20;
    b.writeUInt32LE(l.bidQty, at);
    b.writeUInt32LE(l.askQty, at + 4);
    b.writeUInt16LE(l.bidOrders, at + 8);
    b.writeUInt16LE(l.askOrders, at + 10);
    b.writeFloatLE(l.bidPrice, at + 12);
    b.writeFloatLE(l.askPrice, at + 16);
  });
  return b;
}

export function disconnectPacket(reason: number) {
  const b = header(Buffer.alloc(10), 50, 0, 0);
  b.writeInt16LE(reason, 8);
  return b;
}
