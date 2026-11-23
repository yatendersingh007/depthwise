import { describe, expect, it } from "vitest";
import { BrokerAccessError } from "../../exchanges/errors.js";
import { fakeDhan, SECRET_A } from "../../test/dhanFakes.js";
import { generateAccessToken } from "./client.js";
import { DhanSession, type DhanCredential } from "./session.js";

const T0 = Date.parse("2026-11-23T05:00:00Z");

function setup(cred: Partial<DhanCredential> = {}) {
  let t = T0;
  const clock = { now: () => t, advance: (ms: number) => (t += ms) };
  const dhan = fakeDhan({ "1000000001": { pin: "123456", totpSecret: SECRET_A, close: 100 } }, clock.now);
  const tokens: string[] = [];
  const session = new DhanSession(
    { key: "user:u1", mode: "totp", clientId: "1000000001", pin: "123456", totpSecret: SECRET_A, ...cred },
    { fetch: dhan.fetch, now: clock.now, paceMs: { data: 0, quote: 0 }, onToken: (x) => tokens.push(x.token) },
  );
  return { session, dhan, clock, tokens };
}

const history = (s: DhanSession) => s.api("data", "POST", "/charts/historical", { securityId: "13", exchangeSegment: "IDX_I", instrument: "INDEX", fromDate: "2026-11-01", toDate: "2026-11-21" });

describe("Dhan session", () => {
  it("signs in once and reuses the token; concurrent calls share one login", async () => {
    const { session, dhan, tokens } = setup();
    await Promise.all([history(session), history(session), session.profile()]);
    await history(session);
    expect(dhan.state.logins).toBe(1);
    expect(tokens).toHaveLength(1);
    // Data calls carry the token and client id headers.
    const call = dhan.calls.find((c) => c.url.endsWith("/charts/historical"))!;
    expect(call.headers).toMatchObject({ "access-token": tokens[0], "client-id": "1000000001", "Content-Type": "application/json" });
    expect(call.method).toBe("POST");
  });

  it("signs in again when Dhan refuses the token (401 / DH-901) and retries the call", async () => {
    const { session, dhan, clock } = setup();
    await history(session);
    dhan.revokeAll();
    clock.advance(130_000); // past Dhan's one-token-per-2-minutes rule
    await expect(history(session)).resolves.toMatchObject({ close: [100, 100, 100] });
    expect(dhan.state.logins).toBe(2);
  });

  it("renews 30 minutes before expiry, not before", async () => {
    const { session, dhan, clock } = setup();
    await history(session);
    clock.advance(3600_000);
    await history(session);
    expect(dhan.state.logins).toBe(1);
  });

  it("backs off after a failed login instead of hammering Dhan", async () => {
    const { session, dhan, clock } = setup({ pin: "000000" });
    await expect(history(session)).rejects.toThrow("Dhan refused the login: Invalid PIN entered");
    await expect(history(session)).rejects.toThrow(/retrying in \d+ s/);
    clock.advance(100_000);
    await expect(history(session)).rejects.toThrow(/retrying in/);
    expect(dhan.state.logins).toBe(1);
    clock.advance(30_000); // first backoff is just over 2 minutes
    await expect(history(session)).rejects.toThrow("Invalid PIN");
    expect(dhan.state.logins).toBe(2);
    expect(session.error).toContain("Invalid PIN");
  });

  it("reuses a token saved by an earlier process", async () => {
    const { dhan, clock } = setup();
    const t = await generateAccessToken(dhan.fetch, { clientId: "1000000001", pin: "123456", totpSecret: SECRET_A }, clock.now());
    const session = new DhanSession(
      { key: "user:u1", mode: "totp", clientId: "1000000001", pin: "123456", totpSecret: SECRET_A },
      { fetch: dhan.fetch, now: clock.now, paceMs: { data: 0, quote: 0 }, savedToken: { token: t.token, expiresAt: t.expiresAt } },
    );
    await history(session);
    expect(dhan.state.logins).toBe(1); // only the login above
  });

  it("reports a pasted token as expired once Dhan refuses it (no auto-renew)", async () => {
    const { dhan, clock } = setup();
    const t = await generateAccessToken(dhan.fetch, { clientId: "1000000001", pin: "123456", totpSecret: SECRET_A }, clock.now());
    const session = new DhanSession({ key: "user:u2", mode: "token", clientId: "1000000001", accessToken: t.token }, { fetch: dhan.fetch, now: clock.now, paceMs: { data: 0, quote: 0 } });
    await expect(history(session)).resolves.toBeTruthy();
    dhan.revokeAll();
    const err = await history(session).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BrokerAccessError);
    expect(err).toMatchObject({ code: "broker_token_expired", status: 403 });
    expect(dhan.state.logins).toBe(1);
    await expect(session.token()).rejects.toMatchObject({ code: "broker_token_expired" });
  });
});
