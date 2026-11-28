import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { assertSchemaNotNewer, loadMigrations, migrate, type Migration } from "./migrate.js";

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

  it("refuses a database whose schema is newer than this build", () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    db.exec("INSERT INTO schema_version VALUES (9999,'x',0)");
    expect(() => migrate(db)).toThrow(/9999/);
    expect(() => migrate(db)).toThrow(/refusing to start/);
  });

  it("does not guard an empty migration list, and the guard never creates schema_version", () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    db.exec("INSERT INTO schema_version VALUES (9999,'x',0)");
    expect(migrate(db, [])).toEqual([]);
    const bare = new DatabaseSync(":memory:");
    expect(() => assertSchemaNotNewer(bare, [{ version: 1, name: "001_a.sql", sql: "" }])).toThrow(/schema_version/);
    expect(bare.prepare("SELECT name FROM sqlite_master WHERE name = 'schema_version'").all()).toEqual([]);
  });

  it("skips a migration another instance applied after our snapshot (re-check inside the write lock)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tv-migrate-race-"));
    dirs.push(dir);
    const file = path.join(dir, "t.db");
    const a = new DatabaseSync(file);
    const b = new DatabaseSync(file);
    const m1: Migration = { version: 1, name: "001_a.sql", sql: "CREATE TABLE a (x);" };
    let done = false;
    const m2 = {
      name: "002_b.sql",
      sql: "CREATE TABLE b (x);",
      get version() {
        // Only once A has committed m1 (so its snapshot predates B's row), the other instance records m2.
        if (!done && a.prepare("SELECT 1 FROM schema_version WHERE version=1").get()) {
          done = true;
          b.exec("INSERT INTO schema_version VALUES (2,'x',0)");
        }
        return 2;
      },
    };
    expect(migrate(a, [m1, m2])).toEqual([1]);
    const rows = a.prepare("SELECT name FROM schema_version WHERE version = 2").all();
    expect(rows.map((r) => r.name)).toEqual(["x"]);
    const tables = a.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    expect(tables).not.toContain("b");
    a.close();
    b.close();
  });
});
