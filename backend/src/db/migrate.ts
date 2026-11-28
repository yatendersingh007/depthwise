import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";

export const MIGRATIONS_DIR = fileURLToPath(new URL("./migrations/", import.meta.url));

const FILE_RE = /^(\d{3,})_[a-z0-9_-]+\.sql$/i;

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Numbered `NNN_name.sql` files, ordered by number. Two files with the same number is an error. */
export function loadMigrations(dir = MIGRATIONS_DIR): Migration[] {
  const migrations = readdirSync(dir)
    .map((name) => ({ name, match: FILE_RE.exec(name) }))
    .filter((f): f is { name: string; match: RegExpExecArray } => f.match !== null)
    .map(({ name, match }) => ({ version: Number(match[1]), name, sql: readFileSync(path.join(dir, name), "utf8") }))
    .sort((a, b) => a.version - b.version);
  for (let i = 1; i < migrations.length; i++) {
    if (migrations[i].version === migrations[i - 1].version) {
      throw new Error(`Duplicate migration number ${migrations[i].version}: ${migrations[i - 1].name}, ${migrations[i].name}`);
    }
  }
  return migrations;
}

/**
 * Refuses a database whose recorded schema is newer than this build knows (a rolled-back deploy, or a
 * backup from a newer release). Read only: it never creates `schema_version`, so a read-only handle works.
 * With no migrations to compare against it does nothing.
 */
export function assertSchemaNotNewer(db: DatabaseSync, migrations: readonly Migration[]): void {
  if (migrations.length === 0) return;
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_version").get();
  const appliedMax = Number(row?.v ?? 0);
  const knownMax = Math.max(...migrations.map((m) => m.version));
  if (appliedMax > knownMax) {
    throw new Error(
      `Database schema is at version ${appliedMax} but this build only knows up to ${knownMax}; refusing to start. Deploy the newer build or restore a matching backup.`,
    );
  }
}

/** Applies every migration newer than the recorded schema version, each in its own transaction. */
export function migrate(db: DatabaseSync, migrations = loadMigrations()): number[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  )`);
  assertSchemaNotNewer(db, migrations);
  const applied = new Set(
    db.prepare("SELECT version FROM schema_version").all().map((r) => Number(r.version)),
  );
  const record = db.prepare("INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)");
  const done = db.prepare("SELECT 1 FROM schema_version WHERE version = ?");
  const ran: number[] = [];
  for (const m of migrations) {
    if (applied.has(m.version)) continue;
    // IMMEDIATE takes the write lock up front, so a second instance starting at the same time waits
    // (busy_timeout) instead of racing; it then re-checks whether the first one already applied this.
    db.exec("BEGIN IMMEDIATE");
    try {
      if (done.get(m.version)) {
        db.exec("COMMIT");
        continue;
      }
      db.exec(m.sql);
      record.run(m.version, m.name, Date.now());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new Error(`Migration ${m.name} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    ran.push(m.version);
  }
  return ran;
}
