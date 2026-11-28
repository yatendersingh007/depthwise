import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "../config.js";
import { assertSchemaNotNewer, loadMigrations } from "../db/migrate.js";

/**
 * Restores a backup over the database file. Stop the service first: a database held open by another
 * process is refused. Usage: `node backend/dist/scripts/restore.js <backup-file>`. Run it as the same
 * OS user as the service so the restored file keeps the right owner.
 */

export interface RestoreOptions {
  dbPath: string;
  backupPath: string;
}

export interface RestoreResult {
  /** The previous database, kept next to the new one; null when there was none. */
  preRestore: string | null;
}

const stamp = () => new Date().toISOString().slice(0, 19).replaceAll(":", "-") + "Z";

function validateBackup(backupPath: string): void {
  if (!existsSync(backupPath)) throw new Error(`Backup file not found: ${backupPath}`);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(backupPath, { readOnly: true });
    const rows = db.prepare("PRAGMA integrity_check").all();
    if (rows.length !== 1 || Object.values(rows[0])[0] !== "ok") {
      throw new Error(`Backup failed its integrity check: ${JSON.stringify(rows).slice(0, 300)}`);
    }
    const hasVersion = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'").get();
    if (!hasVersion) throw new Error("Backup has no schema_version table, so it is not a Depthwise database");
    assertSchemaNotNewer(db, loadMigrations());
  } catch (err) {
    if (err instanceof Error && /not a database|malformed|disk image|encrypted/i.test(err.message)) {
      throw new Error(`Backup is not a usable SQLite database: ${err.message}`);
    }
    throw err;
  } finally {
    try {
      db?.close();
    } catch {
      // Already closed.
    }
  }
}

/** Throws when another process has the database open. Only called for a target that exists (probing creates files). */
function assertNotInUse(dbPath: string): void {
  let probe: DatabaseSync | undefined;
  try {
    probe = new DatabaseSync(dbPath);
    probe.exec("PRAGMA busy_timeout = 0");
    probe.exec("PRAGMA locking_mode = EXCLUSIVE");
    probe.exec("BEGIN EXCLUSIVE");
    probe.exec("ROLLBACK");
  } catch (err) {
    throw new Error(`Database is in use: stop the service first (${err instanceof Error ? err.message : String(err)})`);
  } finally {
    try {
      probe?.close();
    } catch {
      // Already closed.
    }
  }
}

export function restoreDatabase({ dbPath, backupPath }: RestoreOptions): RestoreResult {
  if (path.resolve(dbPath) === path.resolve(backupPath)) throw new Error("The backup file is the live database; pick a backup file");
  validateBackup(backupPath);

  const targetExists = existsSync(dbPath);
  if (targetExists) assertNotInUse(dbPath);
  else mkdirSync(path.dirname(dbPath), { recursive: true });
  // No live connection now, and the probe's close checkpointed real frames into the main file.
  rmSync(`${dbPath}-wal`, { force: true });
  rmSync(`${dbPath}-shm`, { force: true });

  const tmp = `${dbPath}.restore.tmp`;
  let preRestore: string | null = null;
  try {
    copyFileSync(backupPath, tmp);
    if (targetExists) {
      preRestore = `${dbPath}.pre-restore-${stamp()}`;
      renameSync(dbPath, preRestore);
    }
    renameSync(tmp, dbPath);
  } catch (err) {
    rmSync(tmp, { force: true });
    if (preRestore && !existsSync(dbPath)) {
      try {
        renameSync(preRestore, dbPath);
      } catch {
        // Leave the pre-restore copy in place for a manual fix.
      }
    }
    throw err;
  }
  return { preRestore };
}

function main(): void {
  const backupPath = process.argv[2];
  if (!backupPath) {
    console.error("Usage: node backend/dist/scripts/restore.js <backup-file>");
    process.exitCode = 2;
    return;
  }
  try {
    const { preRestore } = restoreDatabase({ dbPath: DB_PATH, backupPath: path.resolve(backupPath) });
    console.log(`[restore] restored ${backupPath} to ${DB_PATH}`);
    if (preRestore) console.log(`[restore] previous database kept as ${preRestore}`);
    console.log("[restore] start the service; migrations run on start");
  } catch (err) {
    console.error(`[restore] failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
