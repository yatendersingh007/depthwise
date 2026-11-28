import { randomUUID } from "node:crypto";
import { closeSync, linkSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, utimesSync, writeSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * One Dhan login may be held by one process: every login invalidates the previous token, so two
 * backends sharing a DATA_DIR (one host, or containers on one volume) would keep logging each
 * other out. The holder writes {pid, host, token, startedAt} to DATA_DIR/dhan.lock and touches the
 * file every HEARTBEAT_MS. A process is only "ours" when pid, host and token all match what it wrote.
 *
 * It does NOT protect a second checkout with its own data directory: never run the same DHAN_*
 * credentials outside the production DATA_DIR.
 */
export const LOCK_FILE = "dhan.lock";
export const HEARTBEAT_MS = 30_000;
/** A lock not touched for this long is stale whatever its pid says (pid reuse, SIGKILL, reboot). */
export const STALE_MS = 3 * HEARTBEAT_MS;
/** A holder on another host (another container on a shared volume) is alive while its lock is this fresh. */
export const FOREIGN_ALIVE_MS = 2 * HEARTBEAT_MS;
/**
 * A lock of our own host and pid under another token is only a dead earlier run of ours (a container
 * restart gives the new process pid 1 again) once it has missed more than a heartbeat. A live holder
 * touches it every HEARTBEAT_MS, so two containers sharing a hostname (or host networking) and a volume
 * can no longer take the lock from each other. The margin over one heartbeat absorbs timer jitter.
 */
export const SAME_PID_DEAD_MS = HEARTBEAT_MS * 1.5;
/** An empty or unreadable lock file this young is a writer in the middle of creating it. */
const CREATING_GRACE_MS = 5_000;

export interface LockInfo {
  pid: number;
  host: string;
  token: string;
  startedAt: string;
}

export type LockResult = { held: true; file: string } | { held: false; file: string; holderPid: number };

export interface LockDeps {
  pid?: number;
  host?: string;
  now?: () => number;
  alive?: (pid: number) => boolean;
  /** Lock file name inside the data directory (default dhan.lock); other single-consumer jobs reuse the lock under their own name. */
  fileName?: string;
}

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

function readLock(file: string): { info: LockInfo | null; mtimeMs: number } | null {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return null;
  }
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<LockInfo>;
    if (typeof raw.pid === "number" && typeof raw.token === "string") {
      return { info: { pid: raw.pid, host: typeof raw.host === "string" ? raw.host : "", token: raw.token, startedAt: String(raw.startedAt ?? "") }, mtimeMs };
    }
  } catch {
    // Empty or half written.
  }
  return { info: null, mtimeMs };
}

export class DhanLock {
  readonly file: string;
  readonly token = randomUUID();
  private readonly pid: number;
  private readonly host: string;
  private readonly now: () => number;
  private readonly alive: (pid: number) => boolean;
  private holding = false;

  constructor(
    private readonly dataDir: string,
    deps: LockDeps = {},
  ) {
    this.file = path.join(dataDir, deps.fileName ?? LOCK_FILE);
    this.pid = deps.pid ?? process.pid;
    this.host = deps.host ?? os.hostname();
    this.now = deps.now ?? Date.now;
    this.alive = deps.alive ?? pidAlive;
  }

  get held(): boolean {
    return this.holding;
  }

  /** Whether the lock file's current holder is another live process. */
  private foreignAlive(found: { info: LockInfo | null; mtimeMs: number }): { alive: boolean; pid: number } {
    const age = this.now() - found.mtimeMs;
    const info = found.info;
    if (!info) return { alive: age < CREATING_GRACE_MS, pid: -1 };
    if (age > STALE_MS) return { alive: false, pid: info.pid };
    if (info.host === this.host) {
      // Same pid and host with another token (not one we are refreshing): either an earlier run of ours
      // that is gone, or another live container with the same hostname and pid 1. A live one keeps
      // touching the file, so only a lock that has missed its heartbeat counts as dead.
      if (info.pid === this.pid) return { alive: age <= SAME_PID_DEAD_MS, pid: info.pid };
      return { alive: this.alive(info.pid), pid: info.pid };
    }
    return { alive: age < FOREIGN_ALIVE_MS, pid: info.pid };
  }

  /** Writes the full content to a temp file and hard-links it into place: the lock never shows up empty. */
  private tryCreate(): boolean {
    const tmp = `${this.file}.${this.token}.tmp`;
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify({ pid: this.pid, host: this.host, token: this.token, startedAt: new Date(this.now()).toISOString() } satisfies LockInfo));
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(tmp, this.file);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      return false;
    } finally {
      try {
        unlinkSync(tmp);
      } catch {
        // Already gone.
      }
    }
  }

  /** Takes the lock, or reports the live process that holds it. Safe to call again while blocked. */
  acquire(): LockResult {
    mkdirSync(this.dataDir, { recursive: true });
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.tryCreate()) {
        const after = readLock(this.file);
        if (after?.info?.token === this.token) {
          this.holding = true;
          return { held: true, file: this.file };
        }
        // Someone replaced it between our link and this read: they hold it.
        this.holding = false;
        return { held: false, file: this.file, holderPid: after?.info?.pid ?? -1 };
      }
      const found = readLock(this.file);
      if (!found) continue; // Removed since the failed link: try again.
      if (found.info?.token === this.token) {
        this.holding = true;
        return { held: true, file: this.file };
      }
      const verdict = this.foreignAlive(found);
      if (verdict.alive) return { held: false, file: this.file, holderPid: verdict.pid };
      // Stale: remove it only if it is still the same file we judged (another process may have just taken over).
      const again = readLock(this.file);
      if (again && again.info?.token === found.info?.token && again.mtimeMs === found.mtimeMs) {
        try {
          unlinkSync(this.file);
        } catch {
          // Another process removed it first.
        }
      }
    }
    const last = readLock(this.file);
    return { held: false, file: this.file, holderPid: last?.info?.pid ?? -1 };
  }

  /** Heartbeat: keeps the lock fresh. Returns false when it is no longer ours (removed or taken over). */
  touch(): boolean {
    if (!this.holding) return false;
    const found = readLock(this.file);
    if (found?.info?.token !== this.token) {
      this.holding = false;
      return false;
    }
    try {
      const t = new Date(this.now());
      utimesSync(this.file, t, t);
    } catch {
      this.holding = false;
      return false;
    }
    return true;
  }

  /** Removes the lock when it is ours (never another process's). */
  release(): void {
    this.holding = false;
    if (readLock(this.file)?.info?.token !== this.token) return;
    try {
      unlinkSync(this.file);
    } catch {
      // Already gone.
    }
  }
}

export interface LockKeeperHooks {
  /** A blocked process just took the lock. */
  onAcquired(): void;
  /** The lock was lost while running (a long stall, someone removed it) and could not be taken back. */
  onLost(holderPid: number): void;
}

/**
 * Every `everyMs`: a holder touches the lock; a process that lost it, or never got it, tries again.
 * Returns the function that stops the timer.
 */
export function keepDhanLock(lock: DhanLock, hooks: LockKeeperHooks, everyMs: number = HEARTBEAT_MS): () => void {
  const timer = setInterval(() => {
    try {
      if (lock.held) {
        if (lock.touch()) return;
        const again = lock.acquire();
        if (!again.held) hooks.onLost(again.holderPid);
        return;
      }
      if (lock.acquire().held) hooks.onAcquired();
    } catch (err) {
      console.warn("[dhan] lock keeper:", err instanceof Error ? err.message : err);
    }
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
