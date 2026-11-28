import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { confirmAttempts } from "../auth/confirmAttempts.js";
import { loadMigrations, migrate } from "./migrate.js";

/** Security S1c: migration 051 adds the per-link attempt count to auth_tokens. */
describe("migration 051 (auth_tokens.attempts)", () => {
  const before = (db: DatabaseSync) => {
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db, loadMigrations().filter((m) => m.version <= 50));
    db.prepare("INSERT INTO users (id, email, display_name, created_at) VALUES ('u', 'u@example.com', 'U', 1)").run();
    db.prepare("INSERT INTO auth_tokens (token_hash, user_id, purpose, email, created_at, expires_at) VALUES ('h', 'u', 'verify', 'u@example.com', 1, 9e15)").run();
  };

  it("gives links that already exist an attempt count of 0, and is safe to run twice", () => {
    const db = new DatabaseSync(":memory:");
    before(db);
    expect(migrate(db)).toContain(51);
    expect(migrate(db)).toEqual([]);
    expect(db.prepare("SELECT attempts FROM auth_tokens WHERE token_hash = 'h'").get()).toEqual({ attempts: 0 });
  });

  it("the attempts store does not prepare anything until used, so it can be built on a part-migrated database", () => {
    const db = new DatabaseSync(":memory:");
    before(db);
    expect(() => confirmAttempts(db)).not.toThrow();
  });
});
