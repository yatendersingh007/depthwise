import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { marketDataFor } from "../../ai/marketData.js";
import { symbolSchema } from "../../ai/schemas.js";
import { alertInputSchema } from "../../alerts/schema.js";
import { openDatabase } from "../../db/index.js";
import { createRepos } from "../../db/repos/index.js";
import { PROVIDERS } from "../../exchanges/registry.js";
import { assertServerUsable, ChartsOnlyError } from "../../exchanges/symbols.js";
import { fakeDhan, FakeFeedSource, SECRET_A, TEST_INSTRUMENTS } from "../../test/dhanFakes.js";
import { quotePacket, disconnectPacket } from "../../test/dhanPackets.js";
import { startTestApp, type TestClient } from "../../test/harness.js";
import { attachHub } from "../../ws/hub.js";
import { DhanInstruments } from "./instruments.js";
import { SEGMENTS } from "./packets.js";
import { DhanService, dhanService, installDhanService } from "./service.js";

const ENCRYPTION = "test-encryption-secret-test-encryption-secret";
const OWNER = { id: "9000000009", pin: "111111", secret: "MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK" };
const ALICE = { id: "1000000001", pin: "123456", secret: SECRET_A };

const ENV_KEYS = ["DHAN_CLIENT_ID", "DHAN_PIN", "DHAN_TOTP_SECRET", "DHAN_OWNER_EMAILS", "DHAN_PUBLIC_FEED_LICENSED"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
function restoreEnv() {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}

const dhan = fakeDhan({
  [OWNER.id]: { pin: OWNER.pin, totpSecret: OWNER.secret, close: 300 },
});

const instruments = () => {
  const i = new DhanInstruments({ dataDir: null });
  i.set(TEST_INSTRUMENTS);
  return i;
};

function ownerEnv() {
  Object.assign(process.env, { DHAN_CLIENT_ID: OWNER.id, DHAN_PIN: OWNER.pin, DHAN_TOTP_SECRET: OWNER.secret, DHAN_OWNER_EMAILS: "Owner@Example.com, other@example.com" });
}

const closes = (body: unknown) => (body as { close: number }[]).map((c) => c.close);

describe("Dhan REST access, isolation and the licence switch", () => {
  let app: Awaited<ReturnType<typeof startTestApp>>;
  let alice: TestClient;
  let owner: TestClient;
  let other: TestClient;
  let anon: TestClient;

  beforeAll(async () => {
    ownerEnv();
    app = await startTestApp(undefined, undefined, { dhan: { fetch: dhan.fetch, instruments: instruments(), encryptionSecret: ENCRYPTION, dataDir: null, paceMs: { data: 0, quote: 0 } } });
    [alice, owner, other, anon] = [app.client(), app.client(), app.client(), app.client()];
    await alice.register("alice@example.com");
    await owner.register("owner@example.com");
    await other.register("other@example.com");
  });
  afterAll(async () => {
    restoreEnv();
    await app.close();
  });
  afterEach(() => {
    delete process.env.DHAN_PUBLIC_FEED_LICENSED;
  });

  it("answers 401 signed out and 403 broker_not_connected without a feed", async () => {
    const out = await anon.get("/api/klines?symbol=DHAN:NIFTY&interval=1d");
    expect(out.status).toBe(401);
    expect(out.body).toMatchObject({ code: "auth_required", broker: "dhan" });
    for (const path of ["/api/klines?symbol=DHAN:NIFTY&interval=1d", "/api/tickers?symbols=DHAN:NIFTY,DHAN:RELIANCE", "/api/depth?symbol=DHAN:RELIANCE"]) {
      const r = await alice.get(path);
      expect(r.status, path).toBe(403);
      expect(r.body).toEqual({ code: "broker_not_connected", error: "Indian market data isn't available for this account", broker: "dhan" });
    }
    expect((await alice.get("/api/brokers/dhan/status")).body).toEqual({
      connected: false,
      mode: null,
      clientId: null,
      dataPlan: null,
      dataValidity: null,
      tokenValidity: null,
      tokenExpiresAt: null,
      publicFeed: false,
      error: null,
      errorCode: null,
    });
    // The listing is reference data (no prices): anyone may search it.
    const s = await anon.get("/api/symbols?exchange=dhan&q=reli");
    expect(s.status).toBe(200);
    expect(s.body).toEqual([expect.objectContaining({ symbol: "DHAN:RELIANCE", name: "Reliance Industries", assetClass: "stock", currency: "INR", calendarId: "XNSE", timezone: "Asia/Kolkata", tickSize: 0.1 })]);
    expect((await anon.get("/api/symbols?exchange=dhan&q=gift")).body[0]).toMatchObject({ symbol: "DHAN:GIFTNIFTY", assetClass: "index", calendarId: "24x7" });
  });

  it("has no way for a user to save or remove a Dhan login of their own", async () => {
    const put = await alice.put("/api/brokers/dhan", { mode: "totp", clientId: ALICE.id, pin: ALICE.pin, totpSecret: ALICE.secret });
    expect(put.status).toBe(404);
    expect((await alice.del("/api/brokers/dhan")).status).toBe(404);
    expect(JSON.stringify(put.body ?? "")).not.toContain(ALICE.pin);
    // Migration 047 dropped the table the old per-user logins lived in.
    expect(app.ctx.db.prepare("SELECT name FROM sqlite_master WHERE name = 'broker_dhan'").all()).toEqual([]);
    expect((await alice.get("/api/klines?symbol=DHAN:NIFTY&interval=1d")).status).toBe(403);
  });

  it("uses the env login for verified owner emails only, never through the shared candle cache", async () => {
    // Registered but unconfirmed: anyone could have typed the owner's address.
    expect((await owner.get("/api/brokers/dhan/status")).body).toMatchObject({ connected: false, mode: null });
    expect((await owner.get("/api/klines?symbol=DHAN:NIFTY&interval=1d&limit=1")).status).toBe(403);
    app.ctx.db.prepare("UPDATE users SET email_verified_at = 1 WHERE email IN ('owner@example.com', 'other@example.com')").run();
    expect((await owner.get("/api/brokers/dhan/status")).body).toMatchObject({ connected: true, mode: "owner", clientId: "******0009", dataPlan: "Active", dataValidity: "2027-06-30 00:00:00.0", publicFeed: false, error: null });

    const a = await owner.get("/api/klines?symbol=DHAN:NIFTY&interval=1d&limit=3");
    expect(a.status).toBe(200);
    expect(closes(a.body)).toEqual([300, 300, 300]);
    expect(a.headers.get("x-cache")).toBe("bypass");
    expect(a.headers.get("cache-control")).toBe("private, no-store");
    expect(app.ctx.db.prepare("SELECT count(*) AS n FROM candles WHERE source LIKE 'dhan%'").get()).toEqual({ n: 0 });
    // The second owner email is served too; a non-owner still is not.
    expect(closes((await other.get("/api/klines?symbol=DHAN:NIFTY&interval=1d&limit=1")).body)).toEqual([300]);
    expect((await alice.get("/api/klines?symbol=DHAN:NIFTY&interval=1d&limit=1")).status).toBe(403);

    const tick = await owner.get("/api/tickers?symbols=DHAN:NIFTY,DHAN:RELIANCE");
    expect(tick.body).toEqual([
      expect.objectContaining({ symbol: "DHAN:NIFTY", price: 300, source: "dhan" }),
      expect.objectContaining({ symbol: "DHAN:RELIANCE", price: 300 }),
    ]);
    expect(tick.headers.get("cache-control")).toBe("private, no-store");
    expect((await owner.get("/api/depth?symbol=DHAN:RELIANCE")).body).toMatchObject({ source: "dhan" });
    // Intervals Dhan has no candles for are refused up front.
    expect((await owner.get("/api/klines?symbol=DHAN:NIFTY&interval=6h")).status).toBe(400);
    // 4h is built from Dhan's 60-minute bars; it goes the same per-user, never-cached way.
    const four = await owner.get("/api/klines?symbol=DHAN:NIFTY&interval=4h&limit=3");
    expect(four.status).toBe(200);
    expect(four.headers.get("x-cache")).toBe("bypass");
    expect(closes((await owner.get("/api/klines?symbol=DHAN:NIFTY&interval=1m&limit=2")).body)).toEqual([300, 300]);
  });

  it("serves the owner's feed to everyone only with DHAN_PUBLIC_FEED_LICENSED", async () => {
    expect(PROVIDERS.dhan.perUser).toBe(true);
    process.env.DHAN_PUBLIC_FEED_LICENSED = "true";
    expect(PROVIDERS.dhan.perUser).toBe(false);
    const r = await anon.get("/api/klines?symbol=DHAN:NIFTY&interval=1d&limit=3");
    expect(r.status).toBe(200);
    expect(closes(r.body)).toEqual([300, 300, 300]);
    expect(r.headers.get("x-cache")).not.toBe("bypass");
    expect(r.headers.get("cache-control")).toMatch(/^public/);
    expect((await anon.get("/api/brokers/dhan/status")).body).toMatchObject({ connected: true, mode: "public", publicFeed: true, clientId: null, dataPlan: null });
    expect((await alice.get("/api/brokers/dhan/status")).body).toMatchObject({ connected: true, mode: "public", clientId: null });
    delete process.env.DHAN_PUBLIC_FEED_LICENSED;
    expect(PROVIDERS.dhan.perUser).toBe(true);
    // Back to owners only; their reads bypass the shared cache again.
    expect((await alice.get("/api/klines?symbol=DHAN:NIFTY&interval=1d&limit=3")).status).toBe(403);
    expect((await owner.get("/api/klines?symbol=DHAN:NIFTY&interval=1d&limit=3")).headers.get("x-cache")).toBe("bypass");
  });

  it("lists Dhan on /api/markets/exchanges with its per-user flag and intervals", async () => {
    const list = (await anon.get("/api/markets/exchanges")).body as { exchange: string; intervals: string[]; provider: Record<string, unknown> }[];
    const d = list.find((v) => v.exchange === "dhan")!;
    expect(d.intervals).toEqual(["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w", "1M"]);
    expect(d.provider).toMatchObject({ prefix: "DHAN", perUser: true, chartsOnly: true, defaultQuote: "INR", timezone: "Asia/Kolkata", calendarId: "XNSE", assetClasses: ["index", "stock", "etf", "commodity"] });
  });
});

describe("Dhan symbols stay out of server-side features", () => {
  it("refuses them for the AI analyst, alerts and every server feature", async () => {
    expect(() => assertServerUsable("DHAN:NIFTY")).toThrow(ChartsOnlyError);
    expect(() => assertServerUsable("BTCUSDT")).not.toThrow();
    await expect(marketDataFor().klines("DHAN:NIFTY", "1d", { limit: 10 })).rejects.toMatchObject({ code: "charts_only" });
    expect(() => marketDataFor().depth("DHAN:RELIANCE", 10)).toThrow(ChartsOnlyError);
    const s = symbolSchema.safeParse("DHAN:NIFTY");
    expect(s.success).toBe(false);
    expect(s.error?.issues[0].message).toContain("for your charts only");
    const alert = alertInputSchema.safeParse({ symbol: "DHAN:NIFTY", interval: "1h", conditions: [{ kind: "price", op: "above", value: 1 }] });
    expect(alert.success).toBe(false);
    expect(alert.error?.issues.map((i) => i.message)).toContain("Server alerts are not available for Indian market data from your own broker login");
  });

  it("refuses alerts over HTTP", async () => {
    const app = await startTestApp();
    try {
      const c = app.client();
      await c.register("alerts@example.com");
      const r = await c.post("/api/alerts", { symbol: "DHAN:NIFTY", interval: "1h", conditions: [{ kind: "price", op: "above", value: 1 }] });
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).toContain("Server alerts are not available");
    } finally {
      await app.close();
    }
  });
});

describe("Dhan live streams", () => {
  let server: Server;
  let hub: ReturnType<typeof attachHub>;
  let url: string;
  const db = openDatabase(":memory:");
  const repos = createRepos(db);
  const sources = new Map<string, FakeFeedSource>();
  let svc: DhanService;
  let t = Date.parse("2026-11-23T05:00:00Z");
  const users: Record<string, string> = {};
  // Its own fake Dhan on the test clock (TOTP codes follow it).
  const live = fakeDhan({ [OWNER.id]: { pin: OWNER.pin, totpSecret: OWNER.secret, close: 300 } }, () => t);

  beforeAll(async () => {
    restoreEnv();
    // Alice and Bob are both owner emails: one server login, but a socket each.
    Object.assign(process.env, { DHAN_CLIENT_ID: OWNER.id, DHAN_PIN: OWNER.pin, DHAN_TOTP_SECRET: OWNER.secret, DHAN_OWNER_EMAILS: "alice@example.com,bob@example.com" });
    svc = installDhanService(
      new DhanService({
        db,
        fetch: live.fetch,
        instruments: instruments(),
        encryptionSecret: ENCRYPTION,
        dataDir: null,
        paceMs: { data: 0, quote: 0 },
        now: () => t,
        upstream: (protocol) => {
          const s = new FakeFeedSource(protocol.name, protocol);
          sources.set(protocol.name, s);
          return s;
        },
      }),
    );
    for (const name of ["alice", "bob", "carol"]) users[name] = repos.users.create({ email: `${name}@example.com`, displayName: name, passwordHash: "x", emailVerified: true }).id;
    server = createServer();
    hub = attachHub(server, {
      maxSubscriptions: 10,
      maxClients: 100,
      authenticate: (req) => {
        const u = req.headers["x-test-user"];
        return typeof u === "string" ? { userId: users[u], plan: "free" } : null;
      },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  });

  afterAll(async () => {
    restoreEnv();
    hub.close();
    svc.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  const sockets: WebSocket[] = [];
  afterEach(() => {
    for (const ws of sockets.splice(0)) ws.terminate();
  });
  beforeEach(() => expect(dhanService()).toBe(svc));

  async function connect(user?: string) {
    const ws = new WebSocket(url, { headers: user ? { "x-test-user": user } : {} });
    sockets.push(ws);
    const frames: Record<string, unknown>[] = [];
    ws.on("message", (buf) => frames.push(JSON.parse(buf.toString())));
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    return { ws, frames };
  }
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(check()).toBe(true);
  };
  const sub = (symbol: string, channel = "ticker") => JSON.stringify({ op: "sub", channel, symbol });
  const sourceOf = (userId: string) => [...sources.values()].find((s) => (svc.upstreamFor(svc.resolve(userId)) as unknown) === s)!;

  it("gives each user their own upstream and never relays one user's ticks to another", async () => {
    const a = await connect("alice");
    const b = await connect("bob");
    a.ws.send(sub("DHAN:NIFTY"));
    b.ws.send(sub("DHAN:NIFTY"));
    await until(() => sources.size === 2 && [...sources.values()].every((s) => s.topics.has("t|NIFTY")));
    const sa = sourceOf(users.alice);
    const sb = sourceOf(users.bob);
    expect(sa).not.toBe(sb);
    sa.push(quotePacket(SEGMENTS.IDX_I, 13, { ltp: 24100 }));
    await until(() => a.frames.some((f) => f.type === "ticker"));
    expect(a.frames.find((f) => f.type === "ticker")).toMatchObject({ ticker: { symbol: "DHAN:NIFTY", price: 24100 }, exchange: "dhan", source: "dhan" });
    await new Promise((r) => setTimeout(r, 50));
    expect(b.frames.filter((f) => f.type === "ticker")).toEqual([]);

    const c = await connect("carol");
    c.ws.send(sub("DHAN:NIFTY"));
    await until(() => c.frames.length > 0);
    expect(c.frames[0]).toMatchObject({ type: "error", code: "broker_not_connected", error: "Indian market data isn't available for this account" });
    const anon = await connect();
    anon.ws.send(sub("DHAN:NIFTY"));
    await until(() => anon.frames.length > 0);
    expect(anon.frames[0]).toMatchObject({ type: "error", code: "subscription_failed", error: "Sign in to use your own Dhan feed" });
  });

  it("signs in again after Dhan closes the feed with 807 (token expired)", async () => {
    const feed = svc.resolve(users.alice);
    const source = sourceOf(users.alice);
    const endpoint = source.protocol.url as () => Promise<{ url: string }>;
    const first = new URL((await endpoint()).url);
    expect(first.searchParams.get("clientId")).toBe(OWNER.id);
    expect(first.searchParams.get("authType")).toBe("2");
    const logins = live.state.logins;
    source.push(disconnectPacket(807));
    expect(source.restarts).toEqual([false]);
    t += 130_000;
    const second = new URL((await endpoint()).url);
    expect(live.state.logins).toBe(logins + 1);
    expect(second.searchParams.get("token")).not.toBe(first.searchParams.get("token"));
    expect(live.clientOf(second.searchParams.get("token")!)).toBe(OWNER.id);
    expect(feed.session.logins).toBeGreaterThan(0);
  });
});
