import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { openDatabase } from "../../db/index.js";
import { createRepos } from "../../db/repos/index.js";
import { fakeDhan, FakeFeedSource } from "../../test/dhanFakes.js";
import { attachHub } from "../../ws/hub.js";
import { DhanInstruments, type DhanInstrument } from "./instruments.js";
import { DhanService, installDhanService } from "./service.js";

/**
 * Security SEC2, item 2. The live feed seeds (the last REST bar of a new kline topic, a ticker's
 * previous close) ran as "system", which is never charged against the anonymous share of the shared
 * Dhan login's budgets (lead 18). So 100 visitors with no session, each opening one chart stream,
 * could spend the whole data budget through the WebSocket. The seeds now take the classification of
 * the visitor who opened the topic: anonymous visitors together stay inside their half, and a
 * signed-in member's seed is still served. DHAN_* and DHAN_PUBLIC_FEED_LICENSED are set only in
 * this process, with made-up credentials, and put back. No network.
 */

const OWNER = { id: "9000000009", pin: "111111", secret: "MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK" };
const ENV_KEYS = ["DHAN_CLIENT_ID", "DHAN_PIN", "DHAN_TOTP_SECRET", "DHAN_OWNER_EMAILS", "DHAN_PUBLIC_FEED_LICENSED"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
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
const chartCalls = () => dhan.calls.filter((c) => c.url.includes("/v2/charts/")).length;
const db = openDatabase(":memory:");
const repos = createRepos(db);
let svc: DhanService;
let server: Server;
let hub: ReturnType<typeof attachHub>;
let url = "";
let memberId = "";
const sockets: WebSocket[] = [];

beforeAll(async () => {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, { DHAN_CLIENT_ID: OWNER.id, DHAN_PIN: OWNER.pin, DHAN_TOTP_SECRET: OWNER.secret, DHAN_PUBLIC_FEED_LICENSED: "true", DHAN_OWNER_EMAILS: "owner@example.com" });
  const instruments = new DhanInstruments({ dataDir: null });
  instruments.set(Array.from({ length: 400 }, (_, i) => stock(i)));
  svc = installDhanService(
    new DhanService({
      db,
      fetch: dhan.fetch,
      instruments,
      dataDir: null,
      paceMs: { data: 0, quote: 0 },
      prevCloseKeeper: false,
      upstream: (protocol) => new FakeFeedSource(protocol.name, protocol),
    }),
  );
  memberId = repos.users.create({ email: "member@example.com", displayName: "member", passwordHash: "x", emailVerified: true }).id;
  server = createServer();
  hub = attachHub(server, {
    maxSubscriptions: 10,
    maxClients: 1000,
    maxClientsPerIp: 1000,
    authenticate: (req) => (req.headers["x-test-user"] === "member" ? { userId: memberId, plan: "free" } : null),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
});

afterAll(async () => {
  for (const ws of sockets) ws.terminate();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  hub.close();
  svc.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
});

async function connect(member = false) {
  const ws = new WebSocket(url, { headers: member ? { "x-test-user": "member" } : {} });
  sockets.push(ws);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return ws;
}
const kline = (n: number) => JSON.stringify({ op: "sub", channel: "kline", symbol: `DHAN:S${n}`, interval: "1m" });
const until = async (check: () => boolean, tries = 400) => {
  for (let i = 0; i < tries && !check(); i++) await new Promise((r) => setTimeout(r, 10));
};
const ownerSession = () => svc.resolve(undefined).session;

describe("SEC2 item 2: live feed seeds and the anonymous share", () => {
  it("100 anonymous chart streams spend no more than the anonymous half of the data budget, and a member's seed still works", async () => {
    const before = chartCalls();
    const visitors = await Promise.all(Array.from({ length: 100 }, () => connect()));
    visitors.forEach((ws, i) => ws.send(kline(i)));
    // Every subscription reaches the fake upstream; the seeds follow at once.
    const source = (svc.upstreamFor(svc.resolve(undefined)) as FakeFeedSource);
    await until(() => source.topics.size === 100);
    expect(source.topics.size).toBe(100);
    await until(() => ownerSession().anonData.used() >= 150, 150);
    await new Promise((r) => setTimeout(r, 200));
    const spent = chartCalls() - before;
    const anonHalf = 300 * 0.5;
    console.log(`[SEC2] 100 anonymous kline streams made ${spent} Dhan chart calls (data budget 300 a minute, anonymous half ${anonHalf})`);
    expect(spent).toBeLessThanOrEqual(anonHalf);
    expect(ownerSession().anonData.used()).toBeGreaterThan(0);

    // The anonymous half is gone; a signed-in member opening a stream of their own is still seeded.
    const member = await connect(true);
    const mark = chartCalls();
    member.send(kline(300));
    await until(() => chartCalls() > mark);
    expect(chartCalls()).toBeGreaterThan(mark);
    expect(chartCalls() - before).toBeGreaterThan(anonHalf);
  });
});
