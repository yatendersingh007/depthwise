import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type DatabaseSync } from "../db/index.js";
import { usersRepo } from "../db/repos/users.js";
import { confirmAttempts } from "./confirmAttempts.js";
import { authTokensRepo, TOKEN_TTL_MS } from "./tokens.js";

/** Security S1c: the confirm-choice attempt counter lives in the database, so a restart keeps it. */
const T0 = 1_800_000_000_000;
let dir: string;
let file: string;
let db: DatabaseSync;
let userId: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "attempts-"));
  file = path.join(dir, "app.db");
  db = openDatabase(file);
  userId = usersRepo(db).create({ email: "a@example.com", displayName: "A", passwordHash: "x" }).id;
});
afterEach(() => {
  if (db.isOpen) db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("confirmAttempts", () => {
  it("counts down from 5 and refuses the sixth try", () => {
    const token = authTokensRepo(db).issue(userId, "verify", "a@example.com", T0);
    const a = confirmAttempts(db, 5, () => T0 + 1);
    expect(a.left(token)).toBe(5);
    expect([1, 2, 3, 4, 5].map(() => a.take(token))).toEqual([4, 3, 2, 1, 0]);
    expect(a.take(token)).toBeUndefined();
    expect(a.left(token)).toBe(0);
  });

  it("keeps the count across a restart (a new store over a reopened database file)", () => {
    const token = authTokensRepo(db).issue(userId, "verify", "a@example.com", T0);
    const first = confirmAttempts(db, 5, () => T0 + 1);
    for (let i = 0; i < 3; i++) first.take(token);
    db.close();
    db = openDatabase(file);
    const second = confirmAttempts(db, 5, () => T0 + 1);
    expect(second.left(token)).toBe(2);
    expect([second.take(token), second.take(token), second.take(token)]).toEqual([1, 0, undefined]);
  });

  it("two connections to the same database cannot spend more than the cap between them", () => {
    const token = authTokensRepo(db).issue(userId, "verify", "a@example.com", T0);
    const other = openDatabase(file);
    try {
      const stores = [confirmAttempts(db, 5, () => T0 + 1), confirmAttempts(other, 5, () => T0 + 1)];
      const results = Array.from({ length: 12 }, (_, i) => stores[i % 2].take(token));
      expect(results.filter((r) => r !== undefined)).toHaveLength(5);
    } finally {
      other.close();
    }
  });

  it("a newly mailed link starts fresh and the older one stops working", () => {
    const tokens = authTokensRepo(db);
    const old = tokens.issue(userId, "verify", "a@example.com", T0);
    const a = confirmAttempts(db, 5, () => T0 + 1);
    for (let i = 0; i < 5; i++) a.take(old);
    const fresh = tokens.issue(userId, "verify", "a@example.com", T0 + 2);
    expect(a.left(fresh)).toBe(5);
    expect(a.take(fresh)).toBe(4);
    expect(a.take(old)).toBeUndefined();
  });

  it("refuses unknown, used and expired links, and a reset link is not a confirmation link", () => {
    const tokens = authTokensRepo(db);
    const a = confirmAttempts(db, 5, () => T0 + 1);
    expect(a.take("nope")).toBeUndefined();
    const used = tokens.issue(userId, "verify", "a@example.com", T0);
    tokens.consume(used, "verify", T0);
    expect(a.take(used)).toBeUndefined();
    const reset = tokens.issue(userId, "reset", "a@example.com", T0);
    expect(a.take(reset)).toBeUndefined();
    const late = tokens.issue(userId, "verify", "a@example.com", T0);
    expect(confirmAttempts(db, 5, () => T0 + TOKEN_TTL_MS.verify).take(late)).toBeUndefined();
  });

  it("drops the count with the link: revoked links and swept expired links leave no row", () => {
    const tokens = authTokensRepo(db);
    const t = tokens.issue(userId, "verify", "a@example.com", T0);
    confirmAttempts(db, 5, () => T0 + 1).take(t);
    tokens.revokeAll(userId, "verify");
    expect(db.prepare("SELECT count(*) AS n FROM auth_tokens WHERE attempts > 0").get()).toEqual({ n: 0 });
    const e = tokens.issue(userId, "verify", "a@example.com", T0);
    confirmAttempts(db, 5, () => T0 + 1).take(e);
    tokens.issue(userId, "reset", "a@example.com", T0 + TOKEN_TTL_MS.verify + 1); // any issue sweeps expired rows
    expect(db.prepare("SELECT count(*) AS n FROM auth_tokens WHERE token_hash IS NOT NULL AND purpose = 'verify'").get()).toEqual({ n: 0 });
  });
});
