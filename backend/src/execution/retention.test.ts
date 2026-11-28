import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { startTestApp } from "../test/harness.js";
import { executionRepo } from "./repo.js";
import { startExecutionRetention } from "./retention.js";

const DAY = 86_400_000;

let app: Awaited<ReturnType<typeof startTestApp>>;
let userId: string;

beforeAll(async () => {
  app = await startTestApp();
  await app.client().register("retention@example.com");
  userId = (app.ctx.db.prepare("SELECT id FROM users WHERE email = ?").get("retention@example.com") as { id: string }).id;
});
afterAll(() => app.close());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  app.ctx.db.exec("DELETE FROM order_requests");
});

const insert = (id: string, status: string, createdAt: number) =>
  app.ctx.db.prepare("INSERT INTO order_requests (user_id, client_order_id, environment, status, created_at) VALUES (?, ?, 'testnet', ?, ?)").run(userId, id, status, createdAt);
const ids = () => (app.ctx.db.prepare("SELECT client_order_id AS id FROM order_requests ORDER BY id").all() as { id: string }[]).map((r) => r.id);

describe("order_requests retention", () => {
  it("deletes only finished rows older than the cutoff", () => {
    const old = Date.now() - 100 * DAY;
    insert("old-done", "done", old);
    insert("old-failed", "failed", old);
    insert("old-pending", "pending", old);
    insert("fresh-done", "done", Date.now());
    const n = executionRepo(app.ctx.db, null).pruneOrderRequests(Date.now() - 90 * DAY);
    expect(n).toBe(2);
    expect(ids()).toEqual(["fresh-done", "old-pending"]);
  });

  it("sweeps at start and every 6 hours until stopped", () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const t0 = Date.now();
    insert("a", "done", t0 - 100 * DAY);
    const stop = startExecutionRetention(app.ctx.db, { days: 90 });
    expect(ids()).toEqual([]);
    insert("b", "failed", t0 - 100 * DAY);
    vi.advanceTimersByTime(6 * 3600_000);
    expect(ids()).toEqual([]);
    stop();
    insert("c", "done", t0 - 100 * DAY);
    vi.advanceTimersByTime(24 * 3600_000);
    expect(ids()).toEqual(["c"]);
  });
});
