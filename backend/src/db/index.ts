import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate } from "./migrate.js";

export type { DatabaseSync };

/** Opens (creating if needed) the SQLite database and brings its schema up to date. Pass ":memory:" for tests. */
export function openDatabase(file: string): DatabaseSync {
  const inMemory = file === ":memory:";
  if (!inMemory) mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON");
  if (!inMemory) {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 5000");
  }
  migrate(db);
  return db;
}

/** True when the database answers a trivial query. */
export function isDatabaseHealthy(db: DatabaseSync): boolean {
  try {
    return db.isOpen && db.prepare("SELECT 1 AS ok").get()?.ok === 1;
  } catch {
    return false;
  }
}
