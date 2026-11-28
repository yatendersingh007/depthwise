import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireDhanLock, LOCK_FILE, pidAlive, releaseDhanLock } from "./lock.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "dhan-lock-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A real second process that stays alive until killed. */
function liveProcess() {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  return child;
}

describe("Dhan single-process lock", () => {
  it("takes a free lock and writes the pid", () => {
    const r = acquireDhanLock(dir, 4242);
    expect(r.held).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, LOCK_FILE), "utf8")).pid).toBe(4242);
  });

  it("a second process on the same data dir cannot take it while the first is alive", () => {
    const holder = liveProcess();
    try {
      writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify({ pid: holder.pid }));
      const r = acquireDhanLock(dir, process.pid);
      expect(r).toMatchObject({ held: false, holderPid: holder.pid });
      // The lock is untouched.
      expect(JSON.parse(readFileSync(path.join(dir, LOCK_FILE), "utf8")).pid).toBe(holder.pid);
    } finally {
      holder.kill();
    }
  });

  it("takes over a stale lock whose process is gone", async () => {
    const holder = liveProcess();
    const pid = holder.pid!;
    holder.kill();
    await new Promise((r) => holder.once("exit", r));
    expect(pidAlive(pid)).toBe(false);
    writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify({ pid }));
    const r = acquireDhanLock(dir, process.pid);
    expect(r.held).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, LOCK_FILE), "utf8")).pid).toBe(process.pid);
  });

  it("takes over an unreadable lock file", () => {
    writeFileSync(path.join(dir, LOCK_FILE), "not json");
    expect(acquireDhanLock(dir, 77).held).toBe(true);
  });

  it("a lock this pid already holds counts as ours (a container restart reuses pid 1)", () => {
    writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify({ pid: process.pid }));
    expect(acquireDhanLock(dir, process.pid).held).toBe(true);
  });

  it("releases only its own lock", async () => {
    const holder = liveProcess();
    try {
      writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify({ pid: holder.pid }));
      releaseDhanLock(dir, process.pid);
      expect(existsSync(path.join(dir, LOCK_FILE))).toBe(true);
    } finally {
      holder.kill();
      await new Promise((r) => holder.once("exit", r));
    }
    expect(acquireDhanLock(dir, 5150).held).toBe(true);
    releaseDhanLock(dir, 5150);
    expect(existsSync(path.join(dir, LOCK_FILE))).toBe(false);
  });
});
