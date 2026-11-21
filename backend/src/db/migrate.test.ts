import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { loadMigrations, migrate } from "./migrate.js";

const dirs: string[] = [];
const tempDir = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tv-migrations-"));
  dirs.push(dir);
  for (const [name, sql] of Object.entries(files)) writeFileSync(path.join(dir, name), sql);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("migrate", () => {
  it("applies the shipped migrations once", () => {
    const db = new DatabaseSync(":memory:");
    expect(migrate(db).length).toBeGreaterThan(0);
    expect(migrate(db)).toEqual([]);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(["users", "sessions", "user_state", "schema_version"]));
  });

  it("orders by number, ignores other files and rejects duplicates", () => {
    const dir = tempDir({ "010_b.sql": "", "002_a.sql": "", "notes.md": "" });
    expect(loadMigrations(dir).map((m) => m.version)).toEqual([2, 10]);
    expect(() => loadMigrations(tempDir({ "003_x.sql": "", "003_y.sql": "" }))).toThrow(/Duplicate/);
  });

  it("rolls back a failing migration", () => {
    const db = new DatabaseSync(":memory:");
    const dir = tempDir({ "001_ok.sql": "CREATE TABLE a (x);", "002_bad.sql": "CREATE TABLE b (y); NOT SQL;" });
    expect(() => migrate(db, loadMigrations(dir))).toThrow(/002_bad/);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    expect(tables).toContain("a");
    expect(tables).not.toContain("b");
  });
});
