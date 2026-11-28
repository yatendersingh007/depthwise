import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR, DB_PATH } from "../config.js";

/**
 * Consistent online backup of the SQLite database (VACUUM INTO, safe while the server runs), with
 * retention and an optional upload hook. Run in production as `node backend/dist/scripts/backup.js`.
 * The source is opened with a plain DatabaseSync: openDatabase would migrate it and could create it.
 */

const HOOK_TIMEOUT_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const BACKUP_NAME_RE = /^backup-\d{4}-\d{2}-\d{2}.*\.db$/;

export interface BackupOptions {
  dbPath: string;
  dir: string;
  /** Delete backups older than this many days; 0 keeps everything. */
  retainDays: number;
  /** Shell command run after a successful backup, with BACKUP_FILE set. The off-site upload goes here. */
  hook?: string;
  now?: Date;
}

export interface BackupResult {
  file: string;
  deleted: string[];
  /** Present only when a hook ran. */
  hook?: { ok: boolean; detail: string };
}

const sqlQuote = (p: string) => `'${p.replaceAll("'", "''")}'`;
const stamp = (d: Date) => d.toISOString().slice(0, 19).replaceAll(":", "-") + "Z";

export function parseRetainDays(raw: string | undefined): number {
  const n = raw === undefined || raw === "" ? 14 : Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`BACKUP_RETAIN_DAYS must be a number of days, 0 or more (got "${raw}")`);
  return n;
}

function removeQuietly(file: string): void {
  rmSync(file, { force: true });
}

/** Deletes `backup-YYYY-MM-DD*.db` files older than the cutoff; never `keep`, never partials or pre-restore copies. */
function applyRetention(dir: string, retainDays: number, keep: string, now: number): string[] {
  if (retainDays === 0) return [];
  const cutoff = now - retainDays * DAY_MS;
  const deleted: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!BACKUP_NAME_RE.test(name) || name.includes(".partial") || name.includes(".pre-restore-")) continue;
    const file = path.join(dir, name);
    if (file === keep) continue;
    try {
      const st = statSync(file);
      if (!st.isFile() || st.mtimeMs >= cutoff) continue;
      rmSync(file);
      deleted.push(file);
    } catch {
      // Gone or unreadable: leave it.
    }
  }
  return deleted;
}

export function backupDatabase(opts: BackupOptions): BackupResult {
  const { dbPath, dir, retainDays } = opts;
  if (!Number.isFinite(retainDays) || retainDays < 0) {
    throw new Error(`retainDays must be a number of days, 0 or more (got ${retainDays})`);
  }
  // Opening a missing path would silently create an empty database, so check first.
  if (!existsSync(dbPath)) throw new Error(`Database file not found: ${dbPath}`);
  mkdirSync(dir, { recursive: true });
  const now = opts.now ?? new Date();
  const finalFile = path.join(dir, `backup-${stamp(now)}.db`);
  const partial = `${finalFile}.partial`;
  if (existsSync(finalFile)) throw new Error(`Backup already exists: ${finalFile}`);
  removeQuietly(partial);

  let src: DatabaseSync | undefined;
  let copy: DatabaseSync | undefined;
  try {
    src = new DatabaseSync(dbPath);
    src.exec("PRAGMA busy_timeout = 5000");
    src.exec(`VACUUM INTO ${sqlQuote(partial)}`);
    src.close();
    src = undefined;
    copy = new DatabaseSync(partial, { readOnly: true });
    const rows = copy.prepare("PRAGMA integrity_check").all();
    copy.close();
    copy = undefined;
    if (rows.length !== 1 || Object.values(rows[0])[0] !== "ok") {
      throw new Error(`Integrity check failed on the new backup: ${JSON.stringify(rows)}`);
    }
    renameSync(partial, finalFile);
  } catch (err) {
    for (const h of [src, copy]) {
      try {
        h?.close();
      } catch {
        // Already closed.
      }
    }
    removeQuietly(partial);
    throw err;
  }

  const result: BackupResult = { file: finalFile, deleted: applyRetention(dir, retainDays, finalFile, now.getTime()) };
  if (opts.hook) {
    const r = spawnSync(opts.hook, { shell: true, stdio: "inherit", timeout: HOOK_TIMEOUT_MS, env: { ...process.env, BACKUP_FILE: finalFile } });
    const ok = r.status === 0 && !r.error;
    result.hook = { ok, detail: r.error ? r.error.message : r.signal ? `killed by ${r.signal}` : `exit code ${r.status}` };
  }
  return result;
}

function main(): void {
  try {
    const retainDays = parseRetainDays(process.env.BACKUP_RETAIN_DAYS);
    const dir = process.env.BACKUP_DIR || DATA_DIR;
    const hook = process.env.BACKUP_UPLOAD_CMD || undefined;
    const result = backupDatabase({ dbPath: DB_PATH, dir, retainDays, hook });
    console.log(`[backup] wrote ${result.file}`);
    for (const f of result.deleted) console.log(`[backup] removed old backup ${f}`);
    if (result.hook) {
      console.log(`[backup] upload hook ${result.hook.ok ? "ok" : "FAILED"} (${result.hook.detail})`);
      if (!result.hook.ok) process.exitCode = 1;
    }
  } catch (err) {
    console.error(`[backup] failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
