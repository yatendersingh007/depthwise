import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDhan, SECRET_A, TEST_INSTRUMENTS } from "../../test/dhanFakes.js";
import { openDatabase } from "../../db/index.js";
import { DhanInstruments } from "./instruments.js";
import { startPlanWatch } from "./planWatch.js";
import { DhanService } from "./service.js";

const PIN = "482916";
const CLIENT_ID = "1000000001";
/** Five days before the fake profile's dataValidity (2027-06-30 IST). */
const SOON = Date.parse("2027-06-25T06:00:00Z");
const FAR = Date.parse("2027-01-01T06:00:00Z");
const DAY = 86_400_000;

function setup(now: () => number) {
  const db = openDatabase(":memory:");
  const instruments = new DhanInstruments({ dataDir: null });
  instruments.set(TEST_INSTRUMENTS);
  const dhan = fakeDhan({ [CLIENT_ID]: { pin: PIN, totpSecret: SECRET_A, close: 100 } }, now);
  const service = new DhanService({ db, dataDir: null, instruments, now, paceMs: { data: 0, quote: 0 }, fetch: dhan.fetch, prevCloseKeeper: false });
  return { dhan, service, done: () => db.close() };
}

const stubLogin = (on: boolean) => {
  vi.stubEnv("DHAN_CLIENT_ID", on ? CLIENT_ID : "");
  vi.stubEnv("DHAN_PIN", on ? PIN : "");
  vi.stubEnv("DHAN_TOTP_SECRET", on ? SECRET_A : "");
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("startPlanWatch", () => {
  it("warns once when the plan ends within 7 days, without secrets", async () => {
    stubLogin(true);
    const { service, dhan, done } = setup(() => SOON);
    const lines: string[] = [];
    const stop = startPlanWatch(service, { now: () => SOON, warn: (l) => lines.push(l) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("5 days");
    for (const s of [PIN, SECRET_A, CLIENT_ID, "eyJ"]) expect(lines[0]).not.toContain(s);
    expect(dhan.calls.some((c) => c.url.endsWith("/v2/profile"))).toBe(true);
    // The health route reads this: the sign-in the watch made, and no error.
    expect(service.ownerSnapshot()).toMatchObject({ error: false, lastLoginAt: SOON });
    stop();
    done();
  });

  it("says nothing while the plan is far from its end", async () => {
    stubLogin(true);
    const { service, done } = setup(() => FAR);
    const lines: string[] = [];
    const stop = startPlanWatch(service, { now: () => FAR, warn: (l) => lines.push(l) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines).toEqual([]);
    stop();
    done();
  });

  it("warns that the plan has ended", async () => {
    stubLogin(true);
    const ended = Date.parse("2027-07-02T06:00:00Z");
    const { service, done } = setup(() => ended);
    const lines: string[] = [];
    const stop = startPlanWatch(service, { now: () => ended, warn: (l) => lines.push(l) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("has ended");
    stop();
    done();
  });

  it("runs again every day and stops when told to", async () => {
    stubLogin(true);
    const { service, done } = setup(() => SOON);
    const lines: string[] = [];
    const stop = startPlanWatch(service, { now: () => SOON, warn: (l) => lines.push(l) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(lines).toHaveLength(2);
    stop();
    await vi.advanceTimersByTimeAsync(3 * DAY);
    expect(lines).toHaveLength(2);
    done();
  });

  it("logs only the Dhan code when the profile cannot be read", async () => {
    stubLogin(true);
    const { done } = setup(() => SOON);
    const lines: string[] = [];
    const fail = Object.assign(new Error("Dhan Data API plan is not active (token eyJsecret)"), { dhanCode: "DH-902" });
    const stop = startPlanWatch({ ownerProfile: () => Promise.reject(fail) }, { now: () => SOON, warn: (l) => lines.push(l) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("DH-902");
    expect(lines[0]).not.toContain("eyJsecret");
    stop();
    done();
  });

  it("does nothing without the owner login", async () => {
    stubLogin(false);
    const { service, dhan, done } = setup(() => SOON);
    expect(service.ownerSnapshot()).toBeNull();
    const lines: string[] = [];
    const stop = startPlanWatch(service, { now: () => SOON, warn: (l) => lines.push(l) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lines).toEqual([]);
    expect(dhan.calls).toEqual([]);
    expect(service.ownerSnapshot()).toBeNull();
    stop();
    done();
  });
});
