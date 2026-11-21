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
const makePool = (max = 2) => {
  const pool = new TrackerPool((s) => new Item(s), { max, idleMs: 1000, now: () => now });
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
});
