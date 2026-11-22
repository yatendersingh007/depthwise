import { afterEach, describe, expect, it } from "vitest";
import { fakeFetch, freshBudgets, memorySnapshots } from "../data/fakeFetch.js";
import { FearGreedProvider, parseFearGreed } from "./index.js";

const BODY = {
  name: "Fear and Greed Index",
  data: [
    { value: "28", value_classification: "Fear", timestamp: "1763683200", time_until_update: "3600" },
    { value: "35", value_classification: "Fear", timestamp: "1763596800" },
    { value: "bad", value_classification: "?", timestamp: "1763510400" },
  ],
  metadata: { error: null },
};

afterEach(() => delete process.env.DISABLED_SOURCES);

describe("Fear & Greed", () => {
  it("parses newest-first rows into an oldest-first history and drops junk", () => {
    const s = parseFearGreed(BODY);
    expect(s.history.map((p) => p.value)).toEqual([35, 28]);
    expect(s.latest).toEqual({ time: 1763683200_000, value: 28, label: "Fear" });
    expect(s.nextUpdateSec).toBe(3600);
  });

  it("surfaces the API's own error", () => {
    expect(() => parseFearGreed({ data: [], metadata: { error: "limit" } })).toThrow("limit");
  });

  it("is keyless, cached, snapshotted and can be switched off", async () => {
    const f = fakeFetch({ "api.alternative.me/fng": { body: BODY } });
    const snapshots = memorySnapshots();
    const p = new FearGreedProvider({ fetch: f.fetch, budget: freshBudgets(), snapshots });
    const got = await p.latest();
    expect(got.asOf).toBe(1763683200_000);
    await p.latest();
    expect(f.calls).toHaveLength(1);
    expect(snapshots.rows[0]).toMatchObject({ source: "feargreed", kind: "index" });
    process.env.DISABLED_SOURCES = "feargreed";
    await expect(p.latest()).rejects.toMatchObject({ code: "source_disabled" });
  });

  it("serves the stored value when offline after a restart", async () => {
    const snapshots = memorySnapshots();
    await new FearGreedProvider({ fetch: fakeFetch({ "alternative.me": { body: BODY } }).fetch, budget: freshBudgets(), snapshots }).latest();
    const offline = new FearGreedProvider({ fetch: fakeFetch({}).fetch, budget: freshBudgets(), snapshots });
    const got = await offline.latest();
    expect(got.stale).toBe(true);
    expect(got.data.latest?.value).toBe(28);
  });
});
