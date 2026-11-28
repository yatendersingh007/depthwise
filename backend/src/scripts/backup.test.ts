import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../db/index.js";
import { backupDatabase, parseRetainDays } from "./backup.js";
import { restoreDatabase } from "./restore.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "tv-backup-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const BACKUP_RE = /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.db$/;
const ls = (d: string) => readdirSync(d).sort();

/** A migrated database with a `probe` table holding `rows`, left open (WAL) when `keepOpen`. */
function makeDb(dir: string, rows: string[] = ["one"], keepOpen = false) {
  const file = path.join(dir, "t.db");
  const db = openDatabase(file);
  db.exec("CREATE TABLE IF NOT EXISTS probe (v TEXT)");
  for (const r of rows) db.prepare("INSERT INTO probe (v) VALUES (?)").run(r);
  if (!keepOpen) db.close();
  return { file, db };
}
const probeRows = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare("SELECT v FROM probe ORDER BY rowid").all().map((r) => String(r.v));
  } finally {
    db.close();
  }
};

describe("backupDatabase", () => {
  it("copies a database that is open in WAL mode, consistently", () => {
    const dir = tmp();
    const { file, db } = makeDb(dir, ["one", "two"], true);
    const out = path.join(dir, "out");
    const res = backupDatabase({ dbPath: file, dir: out, retainDays: 14 });
    expect(path.basename(res.file)).toMatch(BACKUP_RE);
    expect(ls(out)).toEqual([path.basename(res.file)]);
    const copy = new DatabaseSync(res.file, { readOnly: true });
    expect(copy.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
    expect(copy.prepare("SELECT v FROM probe ORDER BY rowid").all().map((r) => r.v)).toEqual(["one", "two"]);
    const count = (d: DatabaseSync) => d.prepare("SELECT COUNT(*) AS n FROM schema_version").get()?.n;
    expect(count(copy)).toBe(count(db));
    copy.close();
    db.close();
  });
});

describe("backup retention", () => {
  const old = (file: string) => utimesSync(file, new Date("2020-01-02"), new Date("2020-01-02"));
  function seed(dir: string) {
    for (const n of ["backup-2020-01-01.db", "notes.db", "tradeview.db", "backup-2020-01-01.db.partial", "tradeview.db.pre-restore-2020-01-01T00-00-00Z"]) {
      writeFileSync(path.join(dir, n), "x");
      old(path.join(dir, n));
    }
  }

  it("removes only old backup-*.db files", () => {
    const dir = tmp();
    const { file } = makeDb(dir);
    seed(dir);
    const res = backupDatabase({ dbPath: file, dir, retainDays: 7 });
    expect(res.deleted.map((f) => path.basename(f))).toEqual(["backup-2020-01-01.db"]);
    expect(existsSync(path.join(dir, "backup-2020-01-01.db"))).toBe(false);
    for (const n of ["notes.db", "tradeview.db", "backup-2020-01-01.db.partial", "tradeview.db.pre-restore-2020-01-01T00-00-00Z", path.basename(res.file)]) {
      expect(existsSync(path.join(dir, n)), n).toBe(true);
    }
  });

  it("keeps everything when retainDays is 0", () => {
    const dir = tmp();
    const { file } = makeDb(dir);
    seed(dir);
    expect(backupDatabase({ dbPath: file, dir, retainDays: 0 }).deleted).toEqual([]);
    expect(existsSync(path.join(dir, "backup-2020-01-01.db"))).toBe(true);
  });

  it("rejects NaN and negative values without deleting anything", () => {
    const dir = tmp();
    const { file } = makeDb(dir);
    seed(dir);
    expect(() => backupDatabase({ dbPath: file, dir, retainDays: Number.NaN })).toThrow(/retainDays/);
    expect(() => backupDatabase({ dbPath: file, dir, retainDays: -1 })).toThrow(/retainDays/);
    expect(() => parseRetainDays("abc")).toThrow(/BACKUP_RETAIN_DAYS/);
    expect(() => parseRetainDays("-3")).toThrow(/BACKUP_RETAIN_DAYS/);
    expect(parseRetainDays(undefined)).toBe(14);
    expect(parseRetainDays("0")).toBe(0);
    expect(existsSync(path.join(dir, "backup-2020-01-01.db"))).toBe(true);
    expect(readdirSync(dir).filter((n) => BACKUP_RE.test(n))).toEqual([]);
  });
});

describe("backup failures", () => {
  it("a missing source throws and creates nothing", () => {
    const dir = tmp();
    const missing = path.join(dir, "nope.db");
    expect(() => backupDatabase({ dbPath: missing, dir: path.join(dir, "out"), retainDays: 14 })).toThrow(/not found/);
    expect(existsSync(missing)).toBe(false);
    expect(existsSync(path.join(dir, "out"))).toBe(false);
    expect(ls(dir)).toEqual([]);
  });

  it("a non-SQLite source throws and leaves no backup or partial", () => {
    const dir = tmp();
    const bad = path.join(dir, "bad.db");
    writeFileSync(bad, "this is not a database, just text ".repeat(50));
    const out = path.join(dir, "out");
    expect(() => backupDatabase({ dbPath: bad, dir: out, retainDays: 14 })).toThrow();
    expect(ls(out)).toEqual([]);
  });
});

describe("backup upload hook", () => {
  const MARK_HOOK = `node -e "require('fs').writeFileSync(process.env.MARK, process.env.BACKUP_FILE)"`;

  it("runs with BACKUP_FILE set", () => {
    const dir = tmp();
    const { file } = makeDb(dir);
    const mark = path.join(dir, "mark.txt");
    process.env.MARK = mark;
    try {
      const res = backupDatabase({ dbPath: file, dir, retainDays: 14, hook: MARK_HOOK });
      expect(res.hook?.ok).toBe(true);
      expect(readFileSync(mark, "utf8")).toBe(res.file);
    } finally {
      delete process.env.MARK;
    }
  });

  it("a failing hook keeps the backup and reports failure", () => {
    const dir = tmp();
    const { file } = makeDb(dir);
    const res = backupDatabase({ dbPath: file, dir, retainDays: 14, hook: `node -e "process.exit(1)"` });
    expect(res.hook).toMatchObject({ ok: false });
    expect(existsSync(res.file)).toBe(true);
  });
});

describe("restoreDatabase", () => {
  /** A target database with rows `old`, plus a backup of a database with rows `fresh`. */
  const mkdirIn = (dir: string, name: string) => {
    const d = path.join(dir, name);
    mkdirSync(d, { recursive: true });
    return d;
  };
  function setup() {
    const dir = tmp();
    const src = makeDb(path.join(mkdirIn(dir, "src")), ["fresh"]);
    const backup = backupDatabase({ dbPath: src.file, dir: path.join(dir, "bk"), retainDays: 0 }).file;
    const target = makeDb(mkdirIn(dir, "live"), ["old"], true);
    return { dir, backup, target };
  }
  it("refuses while another connection holds the database, and changes nothing", () => {
    const { backup, target } = setup();
    expect(() => restoreDatabase({ dbPath: target.file, backupPath: backup })).toThrow(/in use/);
    target.db.close();
    expect(probeRows(target.file)).toEqual(["old"]);
    expect(ls(path.dirname(target.file)).filter((n) => n.includes("pre-restore") || n.includes("restore.tmp"))).toEqual([]);
  });

  it("restores over a stale -wal, keeps the old database as pre-restore and leaves no -wal or -shm", () => {
    const { backup, target } = setup();
    target.db.close();
    writeFileSync(`${target.file}-wal`, "stale garbage");
    writeFileSync(`${target.file}-shm`, "stale garbage");
    const res = restoreDatabase({ dbPath: target.file, backupPath: backup });
    expect(probeRows(target.file)).toEqual(["fresh"]);
    expect(existsSync(`${target.file}-wal`)).toBe(false);
    expect(existsSync(`${target.file}-shm`)).toBe(false);
    expect(res.preRestore).toMatch(/\.pre-restore-/);
    expect(probeRows(res.preRestore as string)).toEqual(["old"]);
    expect(existsSync(`${target.file}.restore.tmp`)).toBe(false);
    // The restored file opens and migrates like a normal database.
    const db = openDatabase(target.file);
    expect(db.prepare("SELECT COUNT(*) AS n FROM probe").get()?.n).toBe(1);
    db.close();
  });

  it("refuses a corrupt backup", () => {
    const { dir, target } = setup();
    target.db.close();
    const bad = path.join(dir, "corrupt.db");
    writeFileSync(bad, "not sqlite at all ".repeat(100));
    expect(() => restoreDatabase({ dbPath: target.file, backupPath: bad })).toThrow(/backup/i);
    expect(probeRows(target.file)).toEqual(["old"]);
  });

  it("refuses a backup from a newer schema", () => {
    const { dir, target } = setup();
    target.db.close();
    const src = makeDb(mkdirIn(dir, "newer"), ["x"]);
    const db = new DatabaseSync(src.file);
    db.exec("INSERT INTO schema_version VALUES (9999,'future',0)");
    db.close();
    const backup = backupDatabase({ dbPath: src.file, dir: path.join(dir, "bk2"), retainDays: 0 }).file;
    expect(() => restoreDatabase({ dbPath: target.file, backupPath: backup })).toThrow(/9999/);
    expect(probeRows(target.file)).toEqual(["old"]);
  });

  it("refuses a backup without a schema_version table", () => {
    const { dir, target } = setup();
    target.db.close();
    const plain = path.join(dir, "plain.db");
    const db = new DatabaseSync(plain);
    db.exec("CREATE TABLE probe (v TEXT); INSERT INTO probe VALUES ('p')");
    db.close();
    expect(() => restoreDatabase({ dbPath: target.file, backupPath: plain })).toThrow(/schema_version/);
    expect(probeRows(target.file)).toEqual(["old"]);
  });

  it("refuses the live database as the backup", () => {
    const { target } = setup();
    target.db.close();
    expect(() => restoreDatabase({ dbPath: target.file, backupPath: target.file })).toThrow(/live database/);
  });

  it("restores to a missing target without probing or creating an empty file first", () => {
    const { dir, backup } = setup();
    const dbPath = path.join(dir, "fresh-dir", "tradeview.db");
    const res = restoreDatabase({ dbPath, backupPath: backup });
    expect(res.preRestore).toBeNull();
    expect(probeRows(dbPath)).toEqual(["fresh"]);
    expect(ls(path.dirname(dbPath))).toEqual(["tradeview.db"]);
    expect(statSync(dbPath).size).toBeGreaterThan(0);
  });
});
