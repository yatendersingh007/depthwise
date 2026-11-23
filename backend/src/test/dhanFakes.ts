import { EventEmitter } from "node:events";
import type { DhanFetch } from "../brokers/dhan/client.js";
import type { DhanInstrument } from "../brokers/dhan/instruments.js";
import type { FeedSource } from "../brokers/dhan/service.js";
import { totp } from "../brokers/dhan/totp.js";
import type { StreamMessage, UpstreamStatus } from "../exchanges/types.js";

/**
 * A fake Dhan (login, profile, charts, quotes) for tests: no request ever leaves the process.
 * Accounts are keyed by client ID; each successful login issues a new JWT-looking token; charts
 * answer a close price derived from the account (so tests can tell whose login served a request).
 */

export interface FakeAccount {
  pin: string;
  totpSecret: string;
  /** Close price every bar of this account's charts carries. */
  close: number;
  dataPlan?: string;
}

/** Base32 TOTP secrets for tests. */
export const SECRET_A = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
export const SECRET_B = "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU";

const b64 = (s: string) => Buffer.from(s).toString("base64url");
export const fakeJwt = (sub: string, n: number) => `eyJ${b64(`{"alg":"HS512","n":${n}}`).slice(3) || "hbGc"}.${b64(`{"sub":"${sub}","n":${n}}`)}.${b64(`signature-${sub}-${n}`)}`;

export function fakeDhan(accounts: Record<string, FakeAccount>, now: () => number = Date.now) {
  const tokens = new Map<string, string>(); // token -> clientId
  const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
  let issued = 0;
  /** Tokens the fake now refuses (as if expired: DH-901). */
  const revoked = new Set<string>();
  const state = { logins: 0, failLogins: false };

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const fetch: DhanFetch = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init.method, headers: init.headers, body });
    if (url.startsWith("https://auth.dhan.co/app/generateAccessToken")) {
      state.logins++;
      if (state.failLogins) throw new TypeError(`fetch failed for ${url}`);
      const q = new URL(url).searchParams;
      const id = q.get("dhanClientId") ?? "";
      const acct = accounts[id];
      if (!acct || q.get("pin") !== acct.pin) return json(400, { status: "error", message: "Invalid PIN entered" });
      if (q.get("totp") !== totp(acct.totpSecret, now())) return json(400, { status: "error", message: "Invalid TOTP" });
      const token = fakeJwt(id, ++issued);
      tokens.set(token, id);
      return json(200, { dhanClientId: id, dhanClientName: "Test Trader", accessToken: token, expiryTime: "2099-01-01T09:00:00.5" });
    }
    const token = init.headers["access-token"] ?? "";
    const id = tokens.get(token);
    if (!id || revoked.has(token) || init.headers["client-id"] !== id) {
      return json(401, { errorType: "Invalid_Authentication", errorCode: "DH-901", errorMessage: "Client ID or user generated access token is invalid or expired." });
    }
    const acct = accounts[id];
    if (url.endsWith("/v2/profile")) return json(200, { dhanClientId: id, tokenValidity: "01/01/2099 09:00", dataPlan: acct.dataPlan ?? "Active", dataValidity: "2027-06-30 00:00:00.0" });
    if (url.endsWith("/v2/charts/historical")) {
      // Three daily bars at 00:00 IST, closing at the account's price.
      const t0 = 1795113000; // 2026-11-20 00:00 IST
      const ts = [t0 - 86400 * 3, t0 - 86400, t0];
      return json(200, { open: ts.map(() => acct.close - 1), high: ts.map(() => acct.close + 1), low: ts.map(() => acct.close - 2), close: ts.map(() => acct.close), volume: ts.map(() => 1000), timestamp: ts });
    }
    if (url.endsWith("/v2/charts/intraday")) {
      const t0 = 1795152600; // 2026-11-20 09:15 IST
      const ts = [0, 1, 2].map((i) => t0 + i * 60);
      return json(200, { open: ts.map(() => acct.close), high: ts.map(() => acct.close), low: ts.map(() => acct.close), close: ts.map(() => acct.close), volume: ts.map(() => 10), timestamp: ts });
    }
    if (url.endsWith("/v2/marketfeed/quote")) {
      const data: Record<string, Record<string, unknown>> = {};
      for (const [seg, ids] of Object.entries(body as Record<string, number[]>)) {
        data[seg] = Object.fromEntries(
          ids.map((secId) => [
            String(secId),
            {
              last_price: acct.close,
              average_price: acct.close,
              volume: 100,
              ohlc: { open: acct.close - 5, close: acct.close - 10, high: acct.close + 5, low: acct.close - 6 },
              depth: { buy: [{ quantity: 5, orders: 1, price: acct.close - 0.05 }], sell: [{ quantity: 7, orders: 2, price: acct.close + 0.05 }] },
            },
          ]),
        );
      }
      return json(200, { data, status: "success" });
    }
    return json(404, { errorMessage: "not found" });
  };

  return {
    fetch,
    calls,
    state,
    /** Makes Dhan refuse every token issued so far (as after expiry). */
    revokeAll: () => {
      for (const t of tokens.keys()) revoked.add(t);
    },
    clientOf: (token: string) => tokens.get(token),
  };
}

/** A few served instruments, as the filtered master would list them. */
export const TEST_INSTRUMENTS: DhanInstrument[] = [
  { symbol: "NIFTY", segment: "IDX_I", securityId: "13", instrument: "INDEX", exchange: "NSE", name: "Nifty 50", underlying: "NIFTY", assetClass: "index", tickSize: 0.05, lotSize: 1, calendarId: "XNSE" },
  { symbol: "GIFTNIFTY", segment: "IDX_I", securityId: "5024", instrument: "INDEX", exchange: "NSE", name: "Gift Nifty", underlying: "GIFTNIFTY", assetClass: "index", tickSize: 0.05, lotSize: 1, calendarId: "24x7" },
  { symbol: "RELIANCE", segment: "NSE_EQ", securityId: "2885", instrument: "EQUITY", exchange: "NSE", name: "Reliance Industries", underlying: "RELIANCE", assetClass: "stock", tickSize: 0.1, lotSize: 1, calendarId: "XNSE" },
];

/** A stand-in for the Upstream socket: records topics and lets a test push packets through the protocol. */
export class FakeFeedSource extends EventEmitter implements FeedSource {
  status: UpstreamStatus = { ok: true };
  readonly topics = new Map<string, number>();
  restarts: boolean[] = [];
  stopped: string | null = null;
  constructor(
    readonly name: string,
    readonly protocol: { decode(frame: Buffer): StreamMessage[]; url: unknown; subscribe(t: string[], id: number): string[]; unsubscribe(t: string[], id: number): string[] },
  ) {
    super();
  }
  /** Subscribe frames the protocol produced (what would go to Dhan). */
  readonly sent: string[] = [];
  subscribe(t: string) {
    const n = this.topics.get(t) ?? 0;
    this.topics.set(t, n + 1);
    if (n === 0) this.sent.push(...this.protocol.subscribe([t], 0));
  }
  unsubscribe(t: string) {
    const n = (this.topics.get(t) ?? 0) - 1;
    if (n > 0) this.topics.set(t, n);
    else {
      this.topics.delete(t);
      this.sent.push(...this.protocol.unsubscribe([t], 0));
    }
  }
  restart(immediate = false) {
    this.restarts.push(immediate);
  }
  shutdown(error: string) {
    this.stopped = error;
    this.status = { ok: false, blocked: true, error };
    this.emit("status", this.status);
  }
  /** Feeds a binary frame through the protocol and emits what it yields. */
  push(frame: Buffer) {
    for (const m of this.protocol.decode(frame)) this.emit("message", m);
  }
}
