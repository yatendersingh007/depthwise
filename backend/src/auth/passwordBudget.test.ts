import bcrypt from "bcryptjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startTestApp } from "../test/harness.js";
import { hashPassword, MAX_CONCURRENT_HASHES, MAX_QUEUED_HASHES, verifyPassword } from "./password.js";

/**
 * Security validation A, lead 9: bcryptjs is pure JS on the main thread, so every concurrent hash
 * is another ~100 ms slice the event loop waits behind (measured: 8 concurrent 12 round compares
 * made timers wait ~800 ms). The structural limit asserted here is a budget: at most
 * MAX_CONCURRENT_HASHES run at once, MAX_QUEUED_HASHES wait, the rest are refused with a 429 at once.
 * Nothing here measures time; bcrypt is replaced by a counter.
 */
afterEach(() => vi.restoreAllMocks());

/** bcrypt.compare/hash stand-ins that finish only when `release()` is called, counting what is in flight. */
function slowBcrypt() {
  let active = 0;
  let peak = 0;
  const pending: Array<() => void> = [];
  const gate = <T>(value: T) =>
    new Promise<T>((resolve) => {
      active++;
      peak = Math.max(peak, active);
      pending.push(() => {
        active--;
        resolve(value);
      });
    });
  vi.spyOn(bcrypt, "compare").mockImplementation((() => gate(false)) as never);
  vi.spyOn(bcrypt, "hash").mockImplementation((() => gate("hash")) as never);
  return {
    peak: () => peak,
    active: () => active,
    /** Finishes whatever has started, repeatedly, until `settled` resolves. */
    async until(settled: Promise<unknown>) {
      let done = false;
      void settled.then(() => (done = true));
      for (let i = 0; i < 2000 && !done; i++) {
        await new Promise((r) => setTimeout(r, 2));
        pending.splice(0).forEach((f) => f());
      }
    },
    /** Finishes everything started so far and anything that starts as a result, until idle. */
    async drain() {
      for (let i = 0; i < 200; i++) {
        await new Promise((r) => setImmediate(r));
        const batch = pending.splice(0);
        if (batch.length === 0) return;
        batch.forEach((f) => f());
      }
    },
  };
}

describe("password hashing budget", () => {
  it("never runs more than MAX_CONCURRENT_HASHES at once and refuses what the queue cannot hold", async () => {
    const fake = slowBcrypt();
    const total = MAX_CONCURRENT_HASHES + MAX_QUEUED_HASHES + 10;
    const calls = Array.from({ length: total }, (_, i) =>
      (i % 2 ? verifyPassword("pw", "$2b$04$x", 4) : hashPassword("pw", 4)).then(
        () => "ok" as const,
        (e: { status?: number }) => e.status ?? -1,
      ),
    );
    await new Promise((r) => setImmediate(r));
    expect(fake.active()).toBe(MAX_CONCURRENT_HASHES);
    await fake.drain();
    const results = await Promise.all(calls);
    expect(fake.peak()).toBe(MAX_CONCURRENT_HASHES);
    expect(results.filter((r) => r === "ok")).toHaveLength(MAX_CONCURRENT_HASHES + MAX_QUEUED_HASHES);
    expect(results.filter((r) => r === 429)).toHaveLength(10);
  });

  it("frees its slots afterwards, also when bcrypt throws", async () => {
    const fake = slowBcrypt();
    vi.spyOn(bcrypt, "hash").mockRejectedValueOnce(new Error("boom"));
    await expect(hashPassword("pw", 4)).rejects.toThrow("boom");
    const again = verifyPassword("pw", "$2b$04$x", 4);
    await fake.drain();
    await expect(again).resolves.toBe(false);
    expect(fake.active()).toBe(0);
  });

  it("a flood of logins answers the overflow with 429 and never runs more hashes than the budget", async () => {
    const fake = slowBcrypt();
    const app = await startTestApp({ loginLimit: { windowMs: 60_000, max: 1000 } });
    try {
      let refused = 0;
      const flood = Array.from({ length: MAX_CONCURRENT_HASHES + MAX_QUEUED_HASHES + 8 }, (_, i) =>
        fetch(`${app.base}/api/auth/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: `u${i}@example.com`, password: "whatever1" }),
        }).then((r) => {
          if (r.status === 429) refused++;
          return r.status;
        }),
      );
      // Nothing is released until the 8 overflow requests have been refused: they answer at once, the rest wait for bcrypt.
      await vi.waitFor(() => expect(refused).toBe(8));
      await fake.until(Promise.all(flood));
      const statuses = await Promise.all(flood);
      expect(fake.peak()).toBeLessThanOrEqual(MAX_CONCURRENT_HASHES);
      expect(statuses.filter((s) => s === 429)).toHaveLength(8);
      expect(statuses.filter((s) => s === 401)).toHaveLength(MAX_CONCURRENT_HASHES + MAX_QUEUED_HASHES);
    } finally {
      await app.close();
    }
  });
});
