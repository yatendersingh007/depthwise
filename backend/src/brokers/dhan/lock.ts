import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";

/**
 * One Dhan login may be held by one process: every login invalidates the previous token, so two
 * backends on the same data directory would keep logging each other out. The holder writes its pid
 * to DATA_DIR/dhan.lock; a lock whose pid is no longer alive is stale and is taken over.
 * (Two hosts that share nothing cannot see each other: DEPLOY.md says to run one backend.)
 */
export const LOCK_FILE = "dhan.lock";

export type LockResult = { held: true; file: string } | { held: false; file: string; holderPid: number };

/** Whether `pid` is a running process (EPERM means it exists but belongs to someone else). */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readHolder(file: string): number | null {
  try {
    const pid = (JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown }).pid;
    return typeof pid === "number" ? pid : null;
  } catch {
    return null;
  }
}

/** Takes the lock for `pid` (default this process). A lock already held by this pid counts as ours. */
export function acquireDhanLock(dataDir: string, pid: number = process.pid): LockResult {
  const file = path.join(dataDir, LOCK_FILE);
  mkdirSync(dataDir, { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid, startedAt: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      return { held: true, file };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const holder = readHolder(file);
    if (holder === pid) return { held: true, file };
    if (holder !== null && pidAlive(holder)) return { held: false, file, holderPid: holder };
    // Stale (dead pid) or unreadable: remove it and take it on the next pass.
    try {
      unlinkSync(file);
    } catch {
      // Another process removed it first; the next pass sees what is there now.
    }
  }
  const holder = readHolder(file);
  return { held: false, file, holderPid: holder ?? -1 };
}

/** Removes the lock when it is ours (never another process's). */
export function releaseDhanLock(dataDir: string, pid: number = process.pid): void {
  const file = path.join(dataDir, LOCK_FILE);
  if (readHolder(file) !== pid) return;
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
}
