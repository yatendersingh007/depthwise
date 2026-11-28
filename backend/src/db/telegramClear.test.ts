import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { loadMigrations, migrate } from "./migrate.js";

/** Security S2: chat ids saved before the link flow have no ownership proof, so the migration clears them. */
describe("migration 050 (clear unproven Telegram chat ids)", () => {
  it("clears every saved chat id, flags the cleared rows once, and leaves other settings alone", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db, loadMigrations().filter((m) => m.version <= 48)); // the schema as deployed before the change
    const user = db.prepare("INSERT INTO users (id, email, display_name, created_at) VALUES (?, ?, 'T', 1)");
    for (const id of ["a", "b", "c", "d"]) user.run(id, `${id}@example.com`);
    const row = db.prepare("INSERT INTO alert_channels (user_id, telegram_chat_id, webhook_url, webhook_secret, updated_at) VALUES (?, ?, ?, 's', 1)");
    row.run("a", "424242", "https://hooks.example.com/a"); // someone's pasted id
    row.run("b", "@somechannel", null); // a channel handle
    row.run("c", null, null); // never set one
    row.run("d", "", null); // blank

    migrate(db);

    const rows = db.prepare("SELECT user_id, telegram_chat_id, telegram_cleared, webhook_url FROM alert_channels ORDER BY user_id").all();
    expect(rows).toEqual([
      { user_id: "a", telegram_chat_id: null, telegram_cleared: 1, webhook_url: "https://hooks.example.com/a" },
      { user_id: "b", telegram_chat_id: null, telegram_cleared: 1, webhook_url: null },
      { user_id: "c", telegram_chat_id: null, telegram_cleared: 0, webhook_url: null },
      { user_id: "d", telegram_chat_id: null, telegram_cleared: 0, webhook_url: null },
    ]);
  });
});
