import type { Level } from "./types.js";

/**
 * A local order book kept from a snapshot plus incremental deltas (Bybit,
 * OKX). A delta level with quantity 0 removes that price.
 */
export class LocalBook {
  private bids = new Map<number, number>();
  private asks = new Map<number, number>();

  snapshot(bids: Level[], asks: Level[]) {
    this.bids = new Map(bids);
    this.asks = new Map(asks);
  }

  apply(bids: Level[], asks: Level[]) {
    for (const [p, q] of bids) q === 0 ? this.bids.delete(p) : this.bids.set(p, q);
    for (const [p, q] of asks) q === 0 ? this.asks.delete(p) : this.asks.set(p, q);
  }

  /** The best `n` levels per side, best price first. */
  top(n: number): { bids: Level[]; asks: Level[] } {
    const bids = [...this.bids].sort((a, b) => b[0] - a[0]).slice(0, n);
    const asks = [...this.asks].sort((a, b) => a[0] - b[0]).slice(0, n);
    return { bids, asks };
  }
}

/** Keeps one LocalBook per topic. */
export class BookSet {
  private books = new Map<string, LocalBook>();

  get(topic: string): LocalBook {
    let b = this.books.get(topic);
    if (!b) this.books.set(topic, (b = new LocalBook()));
    return b;
  }

  has(topic: string) {
    return this.books.has(topic);
  }

  reset(topic?: string) {
    if (topic) this.books.delete(topic);
    else this.books.clear();
  }
}

/** Levels as the venues send them: [price, qty, ...extra] strings. */
export const levels = (raw: unknown, scale = 1): Level[] =>
  Array.isArray(raw) ? raw.map((l: string[]) => [+l[0], scale === 1 ? +l[1] : +(+l[1] * scale).toPrecision(12)] as Level).filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q)) : [];
