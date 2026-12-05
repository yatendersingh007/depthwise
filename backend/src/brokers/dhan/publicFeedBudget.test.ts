import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeDhan } from "../../test/dhanFakes.js";
import { startTestApp, type TestClient } from "../../test/harness.js";
import { setPrevCloseFillGap, setQuoteSnapshotTiming, stopPrevCloseKeepers, stopQuoteSnapshots } from "./adapter.js";
import { dhanService } from "./service.js";
import { DhanInstruments, type DhanInstrument } from "./instruments.js";

/**
 * Security validation C, lead 18 (fixed). With the licensed public feed on, every visitor, signed in or
 * not, is served from the owner's one Dhan login, whose upstream budgets are tight (quotes 60 a minute,
 * data 300 a minute and 100,000 a day). These tests drive anonymous traffic against a fake Dhan and a
 * frozen clock and hold the fix to its bounds: anonymous visitors together use at most half of each
 * budget (brokers/dhan/session.ts), signed-in users and the owner are still served when that half is
 * gone, and a list snapshot costs the same upstream calls for one visitor or a hundred (the server
 * refreshes it on its own clock, brokers/dhan/quoteSnapshot.ts). Before the fix, 10 snapshots spent
 * 60 of 60 quote calls, 60 depth reads 60 of 60 and 300 cold chart reads 300 of 300 data calls, and a
 * second visitor then got 503.
 *
 * DHAN_PUBLIC_FEED_LICENSED is set here inside the process, with made-up owner credentials, and put back
 * afterwards. Its default and the owner's decision about it are untouched. No network.
 */

const OWNER = { id: "9000000009", pin: "111111", secret: "MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK" };
const ENV_KEYS = ["DHAN_CLIENT_ID", "DHAN_PIN", "DHAN_TOTP_SECRET", "DHAN_OWNER_EMAILS", "DHAN_PUBLIC_FEED_LICENSED"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const UNIVERSE = 6000;
const stock = (n: number): DhanInstrument => ({
  symbol: `S${n}`,
  segment: "NSE_EQ",
  securityId: String(10_000 + n),
  instrument: "EQUITY",
  exchange: "NSE",
  name: `Stock ${n}`,
  underlying: `S${n}`,
  assetClass: "stock",
  tickSize: 0.05,
  lotSize: 1,
  calendarId: "XNSE",
});

const dhan = fakeDhan({ [OWNER.id]: { pin: OWNER.pin, totpSecret: OWNER.secret, close: 300 } }, () => Date.now());
let app: Awaited<ReturnType<typeof startTestApp>>;
let attacker: TestClient;
let visitor: TestClient;
let member: TestClient;
let owner: TestClient;
const quoteCalls = () => dhan.calls.filter((c) => c.url.endsWith("/v2/marketfeed/quote")).length;
const chartCalls = () => dhan.calls.filter((c) => c.url.includes("/v2/charts/")).length;
let minute = 0;
/** Moves the frozen clock to a fresh minute, so no test inherits the last one's spend. */
const freshMinute = () => vi.setSystemTime(new Date(Date.UTC(2026, 10, 20, 5, (minute += 5), 0)));
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** Starts the shared quote snapshots (and the quote cache) over, as a freshly started server has them. */
const coldServer = () => setQuoteSnapshotTiming({ openMs: 3_600_000, closedMs: 3_600_000 });
const ownerSession = () => dhanService().resolve(undefined).session;
/**
 * Starts a counted test from a quiet server. The background previous-close filler (30 s between reads here, on a
 * real timer) may still hold reads queued by an earlier test; one of them landing inside a counted window is a real
 * upstream call, but not one these tests are about (it is the server's own, against the background share), and on a
 * slow machine it turned 150 anonymous cold reads into 151 data calls. The budget itself held: exactly 150 were
 * answered. Stop the old filler and keeper (dropping what they queued), start fresh ones, let an in-flight read
 * finish, then clear the call log.
 */
const quiet = async () => {
  stopPrevCloseKeepers();
  setPrevCloseFillGap(30_000);
  await new Promise((r) => setTimeout(r, 50));
  dhan.calls.length = 0;
};
const cold = (i: number) => `/api/klines?symbol=DHAN:S${i}&interval=1d&limit=2&endTime=${Date.UTC(2026, 10, 1 + (i % 15)) + i}`;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  freshMinute();
  setPrevCloseFillGap(30_000);
  // The shared refresh must not fire on its own during these tests: every spend below is driven by a request.
  setQuoteSnapshotTiming({ openMs: 3_600_000, closedMs: 3_600_000 });
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, { DHAN_CLIENT_ID: OWNER.id, DHAN_PIN: OWNER.pin, DHAN_TOTP_SECRET: OWNER.secret, DHAN_PUBLIC_FEED_LICENSED: "true", DHAN_OWNER_EMAILS: "owner@example.com" });
  const instruments = new DhanInstruments({ dataDir: null });
  instruments.set(Array.from({ length: UNIVERSE }, (_, i) => stock(i)));
  app = await startTestApp(undefined, undefined, { dhan: { fetch: dhan.fetch, instruments, dataDir: null, paceMs: { data: 0, quote: 0 }, prevCloseKeeper: false } });
  [attacker, visitor, member, owner] = [app.client(), app.client(), app.client(), app.client()];
  await member.register("member@example.com");
  await owner.register("owner@example.com");
  app.ctx.db.prepare("UPDATE users SET email_verified_at = 1 WHERE email IN ('member@example.com', 'owner@example.com')").run();
});
afterAll(async () => {
  stopPrevCloseKeepers();
  stopQuoteSnapshots();
  setPrevCloseFillGap(undefined);
  setQuoteSnapshotTiming(undefined);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await app.close();
  vi.useRealTimers();
});

describe("lead 18: anonymous visitors and the shared Dhan budgets", () => {
  it("ten anonymous whole-listing snapshots cost one fill of the list, and another visitor is still served", async () => {
    freshMinute();
    await quiet();
    for (let i = 0; i < 10; i++) {
      const r = await attacker.get("/api/tickers/snapshot?exchange=dhan");
      expect(r.status).toBe(200);
      expect(r.body.rows).toHaveLength(UNIVERSE);
      advance(5000); // past the 4 s quote cache each time: before the fix every snapshot went upstream again
    }
    advance(-1000);
    const spent = quoteCalls();
    console.log(`[lead 18] 10 anonymous snapshots of ${UNIVERSE} instruments in one minute made ${spent} Dhan quote calls (budget 60 a minute, anonymous half 30)`);
    // One fill of the 6000 instruments is 6 calls of 1000; nothing more until the server's own refresh.
    expect(spent).toBe(UNIVERSE / 1000);
    expect(ownerSession().anonQuote.used()).toBeLessThanOrEqual(30);
    const other = await visitor.get("/api/tickers?symbols=DHAN:S1");
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    const signedIn = await member.get("/api/tickers?symbols=DHAN:S2");
    expect(signedIn.status, JSON.stringify(signedIn.body)).toBe(200);
  });

  it("snapshot calls do not depend on the number of visitors", async () => {
    const calls: number[] = [];
    for (const visitors of [1, 5, 100]) {
      freshMinute();
      coldServer(); // every round starts with its own first fill of the list
      dhan.calls.length = 0;
      for (let v = 0; v < visitors; v++) {
        const r = await (v % 2 ? attacker : visitor).get("/api/tickers/snapshot?exchange=dhan");
        expect(r.status).toBe(200);
      }
      calls.push(quoteCalls());
    }
    console.log(`[lead 18] snapshot quote calls for 1, 5 and 100 visitors: ${calls.join(", ")}`);
    expect(calls).toEqual([UNIVERSE / 1000, UNIVERSE / 1000, UNIVERSE / 1000]);
  }, 120_000);

  it("sixty anonymous depth reads stop at the anonymous half of the quote budget", async () => {
    freshMinute();
    await quiet();
    const statuses: number[] = [];
    for (let i = 0; i < 60; i++) statuses.push((await attacker.get(`/api/depth?symbol=DHAN:S${i}`)).status);
    const ok = statuses.filter((s) => s === 200).length;
    console.log(`[lead 18] 60 anonymous depth reads: ${ok} answered, ${quoteCalls()} Dhan quote calls (budget 60 a minute)`);
    expect(ok).toBe(30);
    expect(statuses.filter((s) => s === 503)).toHaveLength(30);
    expect(quoteCalls()).toBeLessThanOrEqual(30);
    // Anonymous is out for the minute; a signed-in user and the owner are not.
    expect((await visitor.get("/api/depth?symbol=DHAN:S100")).status).toBe(503);
    expect((await member.get("/api/depth?symbol=DHAN:S101")).status).toBe(200);
    expect((await owner.get("/api/depth?symbol=DHAN:S102")).status).toBe(200);
  }, 60_000);

  it("three hundred anonymous cold chart reads stop at the anonymous half of the data budget", async () => {
    freshMinute();
    await quiet();
    let ok = 0;
    for (let i = 0; i < 300; i++) {
      // A different symbol and end time each time: never a cache hit.
      const r = await attacker.get(cold(i));
      if (r.status === 200) ok++;
    }
    console.log(`[lead 18] ${ok} of 300 anonymous cold chart reads answered, ${chartCalls()} Dhan data calls (budget 300 a minute)`);
    expect(ok).toBe(150);
    expect(chartCalls()).toBeLessThanOrEqual(150);
    expect((await visitor.get(cold(301))).status).toBe(503);
    const other = await member.get(`/api/klines?symbol=DHAN:S999&interval=1d&limit=2&endTime=${Date.UTC(2026, 9, 2)}`);
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    expect((await owner.get(cold(302))).status).toBe(200);
  }, 60_000);

  it("the owner is never starved: the anonymous share is full, and the owner still gets the other half", async () => {
    freshMinute();
    await quiet();
    for (let i = 0; i < 40; i++) await attacker.get(`/api/depth?symbol=DHAN:S${i}`);
    const session = ownerSession();
    expect(session.anonQuote.used()).toBe(30);
    // The owner's reads are not counted against the anonymous share, and all 30 of the rest are served.
    for (let i = 0; i < 30; i++) {
      const r = await owner.get(`/api/depth?symbol=DHAN:S${200 + i}`);
      expect(r.status, `owner read ${i}: ${JSON.stringify(r.body)}`).toBe(200);
    }
    expect(session.anonQuote.used()).toBe(30);
    expect(session.quoteBudget.used()).toBe(60);
  }, 60_000);

  it("a hundred anonymous visitors, each asking for a snapshot, a depth read and a cold chart", async () => {
    freshMinute();
    await quiet();
    coldServer();
    dhan.calls.length = 0;
    const list = "/api/tickers/snapshot?exchange=dhan";
    let served = 0;
    for (let v = 0; v < 100; v++) {
      if ((await attacker.get(list)).status === 200) served++;
      await attacker.get(`/api/depth?symbol=DHAN:S${v}`);
      await attacker.get(cold(v + 400));
    }
    const quote = quoteCalls();
    const data = chartCalls();
    console.log(`[lead 18] 100 anonymous visitors (snapshot + depth + cold chart each): ${served} snapshots served, ${quote} quote calls of 60, ${data} data calls of 300`);
    expect(served).toBe(100);
    expect(quote).toBeLessThanOrEqual(30);
    expect(data).toBeLessThanOrEqual(150);
    // Signed-in users are still served from what is left.
    expect(ownerSession().anonQuote.used()).toBe(30);
    expect((await member.get("/api/depth?symbol=DHAN:S500")).status).toBe(200);
    expect((await member.get(cold(600))).status).toBe(200);
  }, 120_000);
});
