import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeDhan } from "../../test/dhanFakes.js";
import { startTestApp, type TestClient } from "../../test/harness.js";
import { setPrevCloseFillGap, stopPrevCloseKeepers } from "./adapter.js";
import { DhanInstruments, type DhanInstrument } from "./instruments.js";

/**
 * Security validation C, lead 18 (NEEDS DECISION, not fixed here). With the licensed public feed on, every
 * visitor, signed in or not, is served from the owner's one Dhan login, whose upstream budgets are tight
 * (quotes 60 a minute, data 300 a minute and 100,000 a day) and are spent by anonymous requests that the
 * per IP limiter charges one unit each. The three tests below drive that with a fake Dhan and a frozen
 * clock and record how few anonymous requests deny a second visitor. The property a fix must give (a
 * second visitor still gets served) is asserted with `it.fails`, so the suite stays green while the gap
 * is open and goes red the day a fix lands, which is the signal to turn them into plain tests.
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
let victim: TestClient;
const quoteCalls = () => dhan.calls.filter((c) => c.url.endsWith("/v2/marketfeed/quote")).length;
const chartCalls = () => dhan.calls.filter((c) => c.url.includes("/v2/charts/")).length;
let minute = 0;
/** Moves the frozen clock to a fresh minute, so no test inherits the last one's spend. */
const freshMinute = () => vi.setSystemTime(new Date(Date.UTC(2026, 10, 20, 5, (minute += 5), 0)));
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  freshMinute();
  setPrevCloseFillGap(30_000);
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, { DHAN_CLIENT_ID: OWNER.id, DHAN_PIN: OWNER.pin, DHAN_TOTP_SECRET: OWNER.secret, DHAN_PUBLIC_FEED_LICENSED: "true" });
  const instruments = new DhanInstruments({ dataDir: null });
  instruments.set(Array.from({ length: UNIVERSE }, (_, i) => stock(i)));
  app = await startTestApp(undefined, undefined, { dhan: { fetch: dhan.fetch, instruments, dataDir: null, paceMs: { data: 0, quote: 0 }, prevCloseKeeper: false } });
  [attacker, victim] = [app.client(), app.client()];
});
afterAll(async () => {
  stopPrevCloseKeepers();
  setPrevCloseFillGap(undefined);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await app.close();
  vi.useRealTimers();
});

describe("lead 18: anonymous visitors spend the shared Dhan budgets (needs decision)", () => {
  it.fails("ten anonymous whole-listing snapshots in a minute use up the quote budget", async () => {
    freshMinute();
    dhan.calls.length = 0;
    let sent = 0;
    for (let i = 0; i < 10; i++) {
      const r = await attacker.get("/api/tickers/snapshot?exchange=dhan");
      expect(r.status).toBe(200);
      sent++;
      advance(5000); // past the 4 s quote cache each time, so every snapshot goes upstream again
    }
    advance(-1000); // 54 s into the minute: the earliest spend is still inside the window
    const spent = quoteCalls();
    console.log(`[lead 18] ${sent} anonymous snapshots of ${UNIVERSE} instruments in one minute made ${spent} Dhan quote calls (budget 60 a minute; the live queue is paced to about 57)`);
    expect(spent).toBeGreaterThanOrEqual(55);
    // The property to hold: a different visitor asking for one quote is still served.
    const other = await victim.get("/api/tickers?symbols=DHAN:S1");
    expect(other.status, JSON.stringify(other.body)).toBe(200);
  });

  it.fails("sixty anonymous depth reads (one uncached quote call each) use up the quote budget", async () => {
    freshMinute();
    dhan.calls.length = 0;
    for (let i = 0; i < 60; i++) {
      const r = await attacker.get(`/api/depth?symbol=DHAN:S${i}`);
      expect(r.status).toBe(200);
    }
    console.log(`[lead 18] 60 anonymous depth reads made ${quoteCalls()} Dhan quote calls`);
    const other = await victim.get("/api/depth?symbol=DHAN:S100");
    expect(other.status, JSON.stringify(other.body)).toBe(200);
  });

  it.fails("three hundred anonymous cold chart reads use up the data budget", async () => {
    freshMinute();
    dhan.calls.length = 0;
    let ok = 0;
    for (let i = 0; i < 300; i++) {
      // A different symbol and end time each time: never a cache hit.
      const r = await attacker.get(`/api/klines?symbol=DHAN:S${i}&interval=1d&limit=2&endTime=${Date.UTC(2026, 10, 1 + (i % 15)) + i}`);
      if (r.status === 200) ok++;
    }
    console.log(`[lead 18] ${ok} of 300 anonymous cold chart reads answered, ${chartCalls()} Dhan data calls (budget 300 a minute)`);
    const other = await victim.get(`/api/klines?symbol=DHAN:S999&interval=1d&limit=2&endTime=${Date.UTC(2026, 9, 2)}`);
    expect(other.status, JSON.stringify(other.body)).toBe(200);
  }, 60_000);
});
