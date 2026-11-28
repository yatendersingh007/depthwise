import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DhanLock, FOREIGN_ALIVE_MS, HEARTBEAT_MS, keepDhanLock, LOCK_FILE, pidAlive, SAME_PID_DEAD_MS, STALE_MS, type LockInfo } from "./lock.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "dhan-lock-"));
  file = path.join(dir, LOCK_FILE);
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const info = (o: Partial<LockInfo> = {}): LockInfo => ({ pid: 4242, host: "host-a", token: "other-token", startedAt: "2026-11-29T00:00:00.000Z", ...o });
/** Writes someone else's lock file, last touched `ageMs` ago. */
function foreignLock(o: Partial<LockInfo>, ageMs = 0) {
  writeFileSync(file, JSON.stringify(info(o)));
  const t = new Date(Date.now() - ageMs);
  utimesSync(file, t, t);
}
const read = () => JSON.parse(readFileSync(file, "utf8")) as LockInfo;
const mine = (o: { pid?: number; host?: string; alive?: (pid: number) => boolean } = {}) => new DhanLock(dir, { pid: 999, host: "host-a", alive: () => false, ...o });

/** A real second process that stays alive until killed. */
function liveProcess() {
  return spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
}
const stop = async (c: ReturnType<typeof liveProcess>) => {
  c.kill();
  await new Promise((r) => c.once("exit", r));
};

describe("Dhan lock: taking it", () => {
  it("takes a free lock and records pid, host and a token", () => {
    const l = mine();
    expect(l.acquire()).toEqual({ held: true, file });
    expect(read()).toMatchObject({ pid: 999, host: "host-a", token: l.token });
    expect(l.held).toBe(true);
  });

  it("a live process on the same host keeps it (a real second process)", async () => {
    const holder = liveProcess();
    try {
      foreignLock({ pid: holder.pid!, host: "host-a" });
      const l = new DhanLock(dir, { pid: process.pid, host: "host-a" });
      expect(l.acquire()).toMatchObject({ held: false, holderPid: holder.pid });
      expect(read().pid).toBe(holder.pid);
    } finally {
      await stop(holder);
    }
  });

  it("takes over a lock whose process is gone", async () => {
    const holder = liveProcess();
    const pid = holder.pid!;
    await stop(holder);
    expect(pidAlive(pid)).toBe(false);
    foreignLock({ pid, host: "host-a" });
    const l = new DhanLock(dir, { pid: process.pid, host: "host-a" });
    expect(l.acquire().held).toBe(true);
    expect(read().token).toBe(l.token);
  });

  it("pid reuse: a live pid does not keep a lock nobody has touched for three heartbeats", () => {
    foreignLock({ pid: 4242, host: "host-a" }, STALE_MS + 1000);
    const l = mine({ alive: () => true });
    expect(l.acquire().held).toBe(true);
  });

  it("a fresh lock of a live pid on this host is held", () => {
    foreignLock({ pid: 4242, host: "host-a" }, 1000);
    expect(mine({ alive: () => true }).acquire()).toMatchObject({ held: false, holderPid: 4242 });
  });

  it("another container (other host) with pid 1 and a fresh lock is held, even where our own pid is 1", () => {
    foreignLock({ pid: 1, host: "container-b" }, 1000);
    const l = new DhanLock(dir, { pid: 1, host: "container-a", alive: () => true });
    expect(l.acquire()).toMatchObject({ held: false, holderPid: 1 });
    expect(read().host).toBe("container-b");
  });

  it("another host's lock not touched for two heartbeats is dead, whatever its pid", () => {
    foreignLock({ pid: 1, host: "container-b" }, FOREIGN_ALIVE_MS + 1000);
    expect(new DhanLock(dir, { pid: 1, host: "container-a", alive: () => true }).acquire().held).toBe(true);
  });

  it("a container restart (same host name, pid 1 again, new token) takes over its own old lock once it has missed a heartbeat", () => {
    foreignLock({ pid: 1, host: "container-a", token: "previous-run" }, SAME_PID_DEAD_MS + 1000);
    const l = new DhanLock(dir, { pid: 1, host: "container-a", alive: () => true });
    expect(l.acquire().held).toBe(true);
    expect(read().token).toBe(l.token);
  });

  it("same host and pid but a lock still inside its heartbeat belongs to a live twin: held", () => {
    foreignLock({ pid: 1, host: "container-a", token: "twin" }, HEARTBEAT_MS / 2);
    const l = new DhanLock(dir, { pid: 1, host: "container-a", alive: () => true });
    expect(l.acquire()).toMatchObject({ held: false, holderPid: 1 });
    expect(read().token).toBe("twin");
  });

  it("an empty lock file younger than 5 s is a writer mid-creation: held", () => {
    writeFileSync(file, "");
    expect(mine().acquire()).toMatchObject({ held: false, holderPid: -1 });
    expect(readFileSync(file, "utf8")).toBe("");
  });

  it("an old empty or unreadable lock file is taken over", () => {
    writeFileSync(file, "not json");
    const t = new Date(Date.now() - 10_000);
    utimesSync(file, t, t);
    expect(mine().acquire().held).toBe(true);
  });

  it("does not remove a stale lock another process took over while we were judging it", () => {
    foreignLock({ pid: 4242, host: "host-a", token: "stale-one" }, 1000);
    let swapped = false;
    const l = mine({
      alive: () => {
        if (!swapped) {
          // Between our read and our unlink, another process replaces the file with its own fresh lock.
          swapped = true;
          foreignLock({ pid: 5151, host: "host-a", token: "new-holder" });
          return false;
        }
        return true;
      },
    });
    expect(l.acquire()).toMatchObject({ held: false, holderPid: 5151 });
    expect(read().token).toBe("new-holder");
  });

  it("two racing instances on one directory: exactly one wins", () => {
    const a = mine({ pid: 1001 });
    const b = mine({ pid: 1002, alive: () => true });
    const results = [a.acquire().held, b.acquire().held];
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});

describe("Dhan lock: keeping and releasing it", () => {
  it("touch refreshes the lock's mtime", () => {
    const l = mine();
    l.acquire();
    const old = new Date(Date.now() - 20_000);
    utimesSync(file, old, old);
    expect(l.touch()).toBe(true);
    expect(Date.now() - statSync(file).mtimeMs).toBeLessThan(5000);
  });

  it("touch reports a lost lock (someone else's token) and stops claiming it", () => {
    const l = mine();
    l.acquire();
    foreignLock({ token: "usurper" });
    expect(l.touch()).toBe(false);
    expect(l.held).toBe(false);
    l.release();
    expect(read().token).toBe("usurper");
  });

  it("releases only its own lock", () => {
    foreignLock({ token: "not-mine" });
    const l = mine({ alive: () => true });
    l.release();
    expect(existsSync(file)).toBe(true);
    const own = mine();
    foreignLock({}, STALE_MS + 1000);
    own.acquire();
    own.release();
    expect(existsSync(file)).toBe(false);
  });
});

describe("Dhan lock keeper", () => {
  it("a blocked process takes the lock within a heartbeat after the holder releases it", () => {
    vi.useFakeTimers();
    const holder = new DhanLock(dir, { pid: 111, host: "h", alive: () => true });
    const waiter = new DhanLock(dir, { pid: 222, host: "h", alive: (pid) => pid === 111 && holder.held });
    expect(holder.acquire().held).toBe(true);
    expect(waiter.acquire().held).toBe(false);
    const onAcquired = vi.fn();
    const stop = keepDhanLock(waiter, { onAcquired, onLost: vi.fn() });
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(onAcquired).not.toHaveBeenCalled();
    holder.release();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(onAcquired).toHaveBeenCalledTimes(1);
    expect(waiter.held).toBe(true);
    // Once held it only touches the lock.
    vi.advanceTimersByTime(HEARTBEAT_MS * 3);
    expect(onAcquired).toHaveBeenCalledTimes(1);
    stop();
  });

  it("two live keepers sharing host and pid (identical hostname, pid 1): exactly one holds after 3 heartbeats", () => {
    vi.useFakeTimers();
    const a = new DhanLock(dir, { pid: 1, host: "same", alive: () => true });
    const b = new DhanLock(dir, { pid: 1, host: "same", alive: () => true });
    const events: string[] = [];
    expect(a.acquire().held).toBe(true);
    expect(b.acquire().held).toBe(false);
    const stopA = keepDhanLock(a, { onAcquired: () => events.push("a+"), onLost: () => events.push("a-") });
    const stopB = keepDhanLock(b, { onAcquired: () => events.push("b+"), onLost: () => events.push("b-") });
    vi.advanceTimersByTime(HEARTBEAT_MS * 3);
    expect([a.held, b.held]).toEqual([true, false]);
    expect(events).toEqual([]);
    expect(read().token).toBe(a.token);
    stopA();
    stopB();
  });

  it("a holder whose lock was taken over reports the loss", () => {
    vi.useFakeTimers();
    const l = new DhanLock(dir, { pid: 111, host: "h", alive: () => true });
    l.acquire();
    foreignLock({ pid: 555, host: "h", token: "usurper" });
    const onLost = vi.fn();
    const stop = keepDhanLock(l, { onAcquired: vi.fn(), onLost });
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(onLost).toHaveBeenCalledWith(555);
    stop();
  });
});
