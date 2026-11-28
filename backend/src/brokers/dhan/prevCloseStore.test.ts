import { describe, expect, it } from "vitest";
import { openDatabase } from "../../db/index.js";
import { PREV_CLOSE_KEEP_DAYS, PrevCloseStore } from "./prevCloseStore.js";

const NOW = Date.parse("2026-11-28T10:00:00+05:30");
const INST = "NSE_EQ:2885";

describe("PrevCloseStore", () => {
  it("keeps closes across a restart (a new store on the same database reads them back)", () => {
    const db = openDatabase(":memory:");
    const first = new PrevCloseStore(db, () => NOW);
    expect(first.putMany("login-a", "2026-11-27", [[INST, 1450.5], ["NSE_EQ:11536", 3300]], "history")).toBe(2);
    const restarted = new PrevCloseStore(db, () => NOW);
    expect(restarted.get("login-a", INST, "2026-11-27")).toBe(1450.5);
    expect(restarted.get("login-a", "NSE_EQ:11536", "2026-11-27")).toBe(3300);
    expect(restarted.count("login-a", "2026-11-27")).toBe(2);
  });

  it("is keyed by IST trading date: the next session starts empty, the old one is untouched", () => {
    const store = new PrevCloseStore(openDatabase(":memory:"), () => NOW);
    store.put("login-a", INST, "2026-11-27", 1450, "quote");
    // The session of Monday 30 Nov has its own key: nothing until its previous close is read.
    expect(store.get("login-a", INST, "2026-11-30")).toBeUndefined();
    store.put("login-a", INST, "2026-11-30", 1462, "quote");
    expect(store.get("login-a", INST, "2026-11-27")).toBe(1450);
    expect(store.get("login-a", INST, "2026-11-30")).toBe(1462);
  });

  it("never serves one login's closes to another", () => {
    const db = openDatabase(":memory:");
    new PrevCloseStore(db, () => NOW).put("login-a", INST, "2026-11-27", 1450, "history");
    const store = new PrevCloseStore(db, () => NOW);
    expect(store.get("login-b", INST, "2026-11-27")).toBeUndefined();
    expect(store.count("login-b", "2026-11-27")).toBe(0);
  });

  it("lets a history close replace a quote one, never the reverse", () => {
    const db = openDatabase(":memory:");
    const store = new PrevCloseStore(db, () => NOW);
    store.put("l", INST, "2026-11-27", 1450, "quote");
    expect(store.put("l", INST, "2026-11-27", 1450.05, "history")).toBe(true);
    expect(store.put("l", INST, "2026-11-27", 1449, "quote")).toBe(false);
    expect(new PrevCloseStore(db, () => NOW).get("l", INST, "2026-11-27")).toBe(1450.05);
  });

  it("does not rewrite an unchanged value and refuses values that are not a price", () => {
    const store = new PrevCloseStore(openDatabase(":memory:"), () => NOW);
    expect(store.put("l", INST, "2026-11-27", 10, "quote")).toBe(true);
    expect(store.put("l", INST, "2026-11-27", 10, "quote")).toBe(false);
    for (const bad of [0, -1, NaN, Infinity]) expect(store.put("l", "NSE_EQ:1", "2026-11-27", bad, "quote")).toBe(false);
    expect(store.count("l", "2026-11-27")).toBe(1);
  });

  it("deletes sessions older than two weeks at start-up and keeps the rest", () => {
    const db = openDatabase(":memory:");
    const old = new PrevCloseStore(db, () => NOW);
    old.put("l", INST, "2026-11-13", 1, "history"); // 15 days before 28 Nov
    old.put("l", INST, "2026-11-14", 2, "history"); // exactly PREV_CLOSE_KEEP_DAYS days back
    old.put("l", INST, "2026-11-27", 3, "history");
    expect(PREV_CLOSE_KEEP_DAYS).toBe(14);
    const fresh = new PrevCloseStore(db, () => NOW);
    expect(fresh.get("l", INST, "2026-11-13")).toBeUndefined();
    expect(fresh.get("l", INST, "2026-11-14")).toBe(2);
    expect(fresh.get("l", INST, "2026-11-27")).toBe(3);
  });

  it("works without a database (memory only, per process)", () => {
    const store = new PrevCloseStore(null, () => NOW);
    store.put("l", INST, "2026-11-27", 7, "quote");
    expect(store.get("l", INST, "2026-11-27")).toBe(7);
    expect(new PrevCloseStore(null, () => NOW).get("l", INST, "2026-11-27")).toBeUndefined();
  });
});
