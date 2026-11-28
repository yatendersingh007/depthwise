import { afterEach, describe, expect, it } from "vitest";
import { TrackerPool } from "./pool.js";

class Item {
  disposed = false;
  constructor(readonly symbol: string) {}
  dispose() {
    this.disposed = true;
  }
}

let now = 0;
const pools: TrackerPool<Item>[] = [];
const makePool = (max = 2, evictAfterMs?: number, restLifeMs?: number) => {
  const pool = new TrackerPool((s) => new Item(s), { max, idleMs: 1000, evictAfterMs, restLifeMs, now: () => now });
  pools.push(pool);
  return pool;
};

afterEach(() => {
  now = 1e12;
  for (const p of pools.splice(0)) p.sweep();
  now = 0;
});

describe("TrackerPool", () => {
  it("reuses one tracker per symbol", () => {
    const pool = makePool();
    expect(pool.acquire("BTCUSDT")).toBe(pool.touch("BTCUSDT"));
    expect(pool.size).toBe(1);
  });

  it("disposes idle trackers only after idleMs and never while held", () => {
    const pool = makePool();
    const held = pool.acquire("BTCUSDT")!;
    const touched = pool.touch("ETHUSDT")!;
    now = 1500;
    pool.sweep();
    expect(touched.disposed).toBe(true);
    expect(held.disposed).toBe(false);
    pool.release("BTCUSDT");
    now = 2000;
    pool.sweep();
    expect(held.disposed).toBe(false);
    now = 2600;
    pool.sweep();
    expect(held.disposed).toBe(true);
    expect(pool.size).toBe(0);
  });

  it("evicts the least recently used idle tracker when full, or refuses", () => {
    const pool = makePool(2);
    const a = pool.touch("AAAUSDT")!;
    now = 10;
    pool.acquire("BBBUSDT");
    now = 20;
    expect(pool.touch("CCCUSDT")).not.toBeNull();
    expect(a.disposed).toBe(true);
    pool.acquire("CCCUSDT");
    expect(pool.touch("DDDUSDT")).toBeNull();
  });

  it("does not let a new symbol displace a recently used idle tracker", () => {
    const pool = makePool(1, 300);
    const a = pool.touch("AAAUSDT")!;
    now = 100;
    expect(pool.touch("BBBUSDT")).toBeNull();
    expect(a.disposed).toBe(false);
    now = 300;
    expect(pool.touch("BBBUSDT")).not.toBeNull();
    expect(a.disposed).toBe(true);
  });

  describe("a tracker only touched over REST cannot be kept forever", () => {
    it("lets a new symbol take the slot once it has been REST-only for restLifeMs, however often it is touched", () => {
      const pool = makePool(1, 300, 1000);
      const a = pool.touch("AAAUSDT")!;
      for (now = 100; now <= 900; now += 100) {
        expect(pool.touch("AAAUSDT")).toBe(a);
        expect(pool.touch("BBBUSDT")).toBeNull();
      }
      now = 1000;
      expect(pool.touch("AAAUSDT")).toBe(a);
      expect(pool.touch("BBBUSDT")).not.toBeNull();
      expect(a.disposed).toBe(true);
    });

    it("never evicts a tracker a WebSocket subscriber holds, and starts its REST-only clock when the last one leaves", () => {
      const pool = makePool(1, 300, 1000);
      const a = pool.acquire("AAAUSDT")!;
      now = 5000;
      expect(pool.touch("BBBUSDT")).toBeNull();
      pool.release("AAAUSDT");
      now = 5200;
      pool.touch("AAAUSDT");
      expect(pool.touch("BBBUSDT")).toBeNull();
      now = 6000;
      pool.touch("AAAUSDT");
      expect(pool.touch("BBBUSDT")).not.toBeNull();
      expect(a.disposed).toBe(true);
    });

    it("leaves a popular symbol alone while nobody else wants the slot", () => {
      const pool = makePool(2, 300, 1000);
      const a = pool.touch("AAAUSDT")!;
      for (now = 100; now <= 5000; now += 100) pool.touch("AAAUSDT");
      expect(a.disposed).toBe(false);
      expect(pool.size).toBe(1);
    });
  });
});
