import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../../db/index.js";
import { UpstreamError } from "../../exchanges/http.js";
import { fakeDhan, fakeJwt, SECRET_A, TEST_INSTRUMENTS } from "../../test/dhanFakes.js";
import { dhanApi, DhanApiError, generateAccessToken } from "./client.js";
import { DhanInstruments } from "./instruments.js";
import { redactDhan } from "./redact.js";
import { DhanService } from "./service.js";
import { DhanSession } from "./session.js";
import { totp } from "./totp.js";

// Dhan takes the PIN and TOTP code in the login URL and the token in the feed URL: no error,
// status or log line may ever carry them.

const PIN = "482916";
const NOW = Date.parse("2026-11-23T05:00:00Z");
const CODE = totp(SECRET_A, NOW);
const TOKEN = fakeJwt("1000000001", 99);
const SECRETS = [PIN, SECRET_A, CODE, TOKEN];

const logs: string[] = [];
function captureConsole() {
  for (const level of ["log", "warn", "error", "info", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack} ${String(a.cause)}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  logs.length = 0;
});

/** Every string an error exposes: message, stack, cause, own properties. */
const surface = (err: unknown) =>
  err instanceof Error ? [err.message, err.stack ?? "", String(err.cause ?? ""), JSON.stringify(err), JSON.stringify(Object.entries(err))].join("\n") : String(err);

const expectClean = (text: string) => {
  for (const s of SECRETS) expect(text).not.toContain(s);
  expect(text).not.toMatch(/generateAccessToken\?(?!\[redacted\])/);
  expect(text).not.toMatch(/pin=\d/);
};

describe("Dhan secret redaction", () => {
  it("strips query secrets, JWTs and known secrets from text", () => {
    const raw = `POST https://auth.dhan.co/app/generateAccessToken?dhanClientId=1&pin=${PIN}&totp=${CODE} failed; wss://api-feed.dhan.co?version=2&token=${TOKEN}&clientId=1 token=${TOKEN} secret ${SECRET_A}`;
    const out = redactDhan(raw, [SECRET_A]);
    expectClean(out);
    expect(out).toContain("https://auth.dhan.co/app/generateAccessToken?[redacted]");
  });

  it("never passes on a network error that quotes the login URL", async () => {
    const fetch = async (url: string) => {
      throw new TypeError(`request to ${url} failed, reason: connect ECONNREFUSED`, { cause: new Error(url) });
    };
    const err = await generateAccessToken(fetch, { clientId: "1000000001", pin: PIN, totpSecret: SECRET_A }, NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("Dhan sign-in is unreachable");
    expectClean(surface(err));
  });

  it("redacts a refusal body that echoes the PIN, code or URL", async () => {
    const fetch = async (url: string) => new Response(JSON.stringify({ status: "error", message: `Invalid pin ${PIN} / totp ${CODE} for ${url}` }), { status: 400 });
    const err = await generateAccessToken(fetch, { clientId: "1000000001", pin: PIN, totpSecret: SECRET_A }, NOW).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/^Dhan refused the login: Invalid pin \[redacted\]/);
    expectClean(surface(err));
  });

  it("redacts a data API error that echoes the token", async () => {
    const fetch = async () => new Response(JSON.stringify({ errorCode: "DH-905", errorMessage: `bad request for token ${TOKEN}` }), { status: 400 });
    const err = await dhanApi(fetch, "POST", "/charts/historical", { token: TOKEN, clientId: "1" }, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expectClean(surface(err));
  });

  it("says in plain words that the Data API plan is not active (DH-902)", async () => {
    const fetch = async () => new Response(JSON.stringify({ errorCode: "DH-902", errorMessage: "Invalid Access" }), { status: 403 });
    const err = await dhanApi(fetch, "GET", "/profile", { token: TOKEN, clientId: "1" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DhanApiError);
    const e = err as DhanApiError;
    expect(e.message).toContain("Data API plan");
    expect(e.dhanCode).toBe("DH-902");
    expect(e.authFailed).toBe(false);
    expectClean(surface(err));
  });

  it("keeps secrets out of session errors and every console line while sign-in fails", async () => {
    captureConsole();
    const fetch = async (url: string) => {
      throw new Error(`socket hang up ${url}`);
    };
    const session = new DhanSession({ key: "owner", mode: "totp", clientId: "1000000001", pin: PIN, totpSecret: SECRET_A }, { fetch, now: () => NOW, paceMs: { data: 0, quote: 0 } });
    const err = await session.api("data", "POST", "/charts/historical", {}).catch((e: unknown) => e);
    expectClean(surface(err));
    expectClean(session.error ?? "");
    expectClean(logs.join("\n"));
  });

  it("keeps secrets out of the live feed's sign-in status and the logs", async () => {
    captureConsole();
    const old = { ...process.env };
    Object.assign(process.env, { DHAN_PUBLIC_FEED_LICENSED: "true", DHAN_CLIENT_ID: "1000000001", DHAN_PIN: PIN, DHAN_TOTP_SECRET: SECRET_A });
    const db = openDatabase(":memory:");
    const instruments = new DhanInstruments({ dataDir: null });
    instruments.set(TEST_INSTRUMENTS);
    const dhan = fakeDhan({});
    const svc = new DhanService({
      db,
      dataDir: null,
      instruments,
      paceMs: { data: 0, quote: 0 },
      fetch: async (url, init) => {
        if (url.includes("auth.dhan.co")) throw new Error(`getaddrinfo ENOTFOUND ${url}`);
        return dhan.fetch(url, init);
      },
    });
    try {
      const feed = svc.resolve(undefined);
      const up = svc.upstreamFor(feed);
      up.subscribe("t|NIFTY");
      for (let i = 0; i < 100 && up.status.ok; i++) await new Promise((r) => setTimeout(r, 10));
      expect(up.status.ok).toBe(false);
      const status = up.status.ok ? "" : up.status.error;
      expect(status).toContain("could not sign in");
      expectClean(status);
      expectClean(logs.join("\n"));
    } finally {
      svc.close();
      db.close();
      process.env = old;
    }
  });
});
