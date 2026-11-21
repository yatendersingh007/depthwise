import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestApp, type TestClient } from "../test/harness.js";
import { PLANS } from "../plans.js";
import { MAX_STATE_VALUE_BYTES } from "./state.js";

let app: Awaited<ReturnType<typeof startTestApp>>;
let c: TestClient;

beforeEach(async () => {
  app = await startTestApp();
  c = app.client();
  await c.register();
});
afterEach(() => app.close());

describe("state", () => {
  it("requires auth", async () => {
    expect((await app.client().get("/api/state")).status).toBe(401);
    expect((await app.client().put("/api/state/tradeview:v1", { value: 1, version: 0 })).status).toBe(401);
  });

  it("creates, lists and updates with versions", async () => {
    const created = await c.put("/api/state/tradeview:v1", { value: { layout: "2h" }, version: 0 });
    expect(created.status).toBe(200);
    expect(created.body.version).toBe(1);

    const updated = await c.put("/api/state/tradeview:v1", { value: { layout: "4" }, version: 1 });
    expect(updated.body.version).toBe(2);

    const all = await c.get("/api/state");
    expect(all.body.items["tradeview:v1"]).toMatchObject({ value: { layout: "4" }, version: 2 });
    expect(typeof all.body.items["tradeview:v1"].updatedAt).toBe("number");
  });

  it("returns 409 with the current item on a stale version", async () => {
    await c.put("/api/state/tradeview:drawings", { value: [1], version: 0 });
    await c.put("/api/state/tradeview:drawings", { value: [1, 2], version: 1 });
    const stale = await c.put("/api/state/tradeview:drawings", { value: ["old"], version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.current).toMatchObject({ value: [1, 2], version: 2 });

    const dupCreate = await c.put("/api/state/tradeview:drawings", { value: [], version: 0 });
    expect(dupCreate.status).toBe(409);

    const missing = await c.put("/api/state/tradeview:none", { value: 1, version: 3 });
    expect(missing.status).toBe(409);
    expect(missing.body.current).toBeNull();
  });

  it("isolates users", async () => {
    await c.put("/api/state/tradeview:alerts", { value: ["mine"], version: 0 });
    const other = app.client();
    await other.register("other@example.com");
    expect((await other.get("/api/state")).body.items).toEqual({});
  });

  it("validates keys, bodies and sizes", async () => {
    expect((await c.put("/api/state/Bad Key", { value: 1, version: 0 })).status).toBe(400);
    expect((await c.put(`/api/state/${"a".repeat(65)}`, { value: 1, version: 0 })).status).toBe(400);
    expect((await c.put("/api/state/tradeview:v1", { version: 0 })).status).toBe(400);
    expect((await c.put("/api/state/tradeview:v1", { value: 1, version: -1 })).status).toBe(400);

    const big = "x".repeat(MAX_STATE_VALUE_BYTES);
    expect((await c.put("/api/state/tradeview:big", { value: big, version: 0 })).status).toBe(413);
    const huge = "x".repeat(MAX_STATE_VALUE_BYTES * 2);
    expect((await c.put("/api/state/tradeview:big", { value: huge, version: 0 })).status).toBe(413);
  });

  it("enforces the plan's key quota", async () => {
    const limit = PLANS.free.limits.stateKeys;
    for (let i = 0; i < limit; i++) {
      expect((await c.put(`/api/state/k${i}`, { value: i, version: 0 })).status).toBe(200);
    }
    const over = await c.put("/api/state/one-too-many", { value: 1, version: 0 });
    expect(over.status).toBe(403);
    expect(over.body.code).toBe("limit_state_keys");
    expect((await c.put("/api/state/k0", { value: "updated", version: 1 })).status).toBe(200);
  });

  it("deletes, optionally checking the version", async () => {
    await c.put("/api/state/tradeview:paper", { value: { cash: 1 }, version: 0 });
    expect((await c.del("/api/state/tradeview:paper?version=5")).status).toBe(409);
    expect((await c.del("/api/state/tradeview:paper?version=1")).status).toBe(204);
    expect((await c.get("/api/state")).body.items).toEqual({});
    expect((await c.del("/api/state/tradeview:paper")).status).toBe(204);
  });
});
