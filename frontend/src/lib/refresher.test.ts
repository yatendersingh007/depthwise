import { describe, expect, it } from "vitest";
import { createRefresher } from "./refresher";

/** A loader the test controls: each call waits until `release()`, and records what it was asked. */
function gated() {
  const calls: { n: number; release: () => void; fail: (e: unknown) => void }[] = [];
  const load = () =>
    new Promise<void>((resolve, reject) => {
      calls.push({ n: calls.length + 1, release: resolve, fail: reject });
    });
  return { calls, load };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createRefresher", () => {
  it("never starts a second run while one is in flight, and never aborts it: the next run follows it", async () => {
    const g = gated();
    const r = createRefresher(g.load, { retryMs: [] });
    r.run();
    await tick();
    // The rows on screen changed three times while the request was out (scrolling, a re-sort).
    r.run();
    r.run();
    r.run();
    await tick();
    expect(g.calls).toHaveLength(1);
    g.calls[0].release();
    await tick();
    // One run follows, not three: it reads the newest rows when it starts.
    expect(g.calls).toHaveLength(2);
    g.calls[1].release();
    await tick();
    expect(g.calls).toHaveLength(2);
    expect(r.attempts).toBe(2);
  });

  it("lets the run in flight finish and deliver its rows (the old code aborted it and lost them)", async () => {
    const delivered: string[] = [];
    let release!: () => void;
    const r = createRefresher(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            delivered.push("first request's rows");
            resolve();
          };
        }),
      { retryMs: [] },
    );
    r.run();
    await tick();
    r.run(); // a new scroll position
    release();
    await tick();
    expect(delivered).toEqual(["first request's rows"]);
  });

  it("retries a failed run after the given delays, then gives up", async () => {
    const sleeps: number[] = [];
    let n = 0;
    const r = createRefresher(
      async () => {
        n++;
        throw new Error("network");
      },
      { retryMs: [10, 30], sleep: async (ms) => void sleeps.push(ms) },
    );
    r.run();
    await tick();
    await tick();
    expect(n).toBe(3); // the run and two retries
    expect(sleeps).toEqual([10, 30]);
    // A later run starts afresh.
    r.run();
    await tick();
    await tick();
    expect(n).toBe(6);
  });

  it("stops retrying once the failure clears", async () => {
    let n = 0;
    const r = createRefresher(
      async () => {
        n++;
        if (n < 2) throw new Error("once");
      },
      { retryMs: [1, 1, 1], sleep: async () => {} },
    );
    r.run();
    await tick();
    await tick();
    expect(n).toBe(2);
  });

  it("does not retry what will not get better: an access refusal, or an abort", async () => {
    let n = 0;
    const refusal = createRefresher(
      async () => {
        n++;
        throw new Error("refused");
      },
      { retryMs: [1, 1], sleep: async () => {}, retryable: (e) => (e as Error).message !== "refused" },
    );
    refusal.run();
    await tick();
    await tick();
    expect(n).toBe(1);
    let aborted = 0;
    const abort = createRefresher(
      async () => {
        aborted++;
        throw new DOMException("aborted", "AbortError");
      },
      { retryMs: [1, 1], sleep: async () => {} },
    );
    abort.run();
    await tick();
    await tick();
    expect(aborted).toBe(1);
  });

  it("does nothing after stop (unmount), and a queued run is dropped", async () => {
    const g = gated();
    const r = createRefresher(g.load, { retryMs: [] });
    r.run();
    await tick();
    r.run(); // queued
    r.stop();
    g.calls[0].release();
    await tick();
    expect(g.calls).toHaveLength(1);
    r.run();
    await tick();
    expect(g.calls).toHaveLength(1);
  });
});
