import { describe, expect, it } from "vitest";
import { preflight } from "./preflight.js";

const good = {
  NODE_ENV: "production",
  FRONTEND_ORIGIN: "https://app.example.com",
  PUBLIC_API_URL: "https://api.example.com",
  KEY_ENCRYPTION_SECRET: "x".repeat(32),
  TRUST_PROXY: "1",
  MAIL_PROVIDER: "resend",
  MAIL_API_KEY: "k",
} satisfies NodeJS.ProcessEnv;

describe("startup preflight", () => {
  it("is silent outside production", () => {
    expect(preflight({})).toEqual({ errors: [], warnings: [] });
    expect(preflight({ NODE_ENV: "test", FRONTEND_ORIGIN: "http://localhost:3000" })).toEqual({ errors: [], warnings: [] });
  });

  it("passes a complete production setup", () => {
    expect(preflight(good)).toEqual({ errors: [], warnings: [] });
  });

  it("fails production on a localhost FRONTEND_ORIGIN", () => {
    const r = preflight({ ...good, FRONTEND_ORIGIN: "http://localhost:3000" });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/FRONTEND_ORIGIN/);
  });

  it("fails production when any one of several origins is local", () => {
    const r = preflight({ ...good, FRONTEND_ORIGIN: "https://app.example.com, http://127.0.0.1:3000" });
    expect(r.errors[0]).toMatch(/127\.0\.0\.1/);
  });

  it("fails production on a localhost PUBLIC_API_URL", () => {
    const r = preflight({ ...good, PUBLIC_API_URL: "http://localhost:4000" });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/PUBLIC_API_URL/);
  });

  it("treats unset or blank values as the localhost defaults", () => {
    const r = preflight({ ...good, FRONTEND_ORIGIN: "", PUBLIC_API_URL: undefined });
    expect(r.errors).toHaveLength(2);
  });

  it("allows localhost when ALLOW_LOCALHOST_ORIGINS=1 (a production-like run on one machine)", () => {
    const r = preflight({ ...good, FRONTEND_ORIGIN: "http://localhost:3000", PUBLIC_API_URL: "http://localhost:4000", ALLOW_LOCALHOST_ORIGINS: "1" });
    expect(r.errors).toEqual([]);
  });

  it("warns on a missing KEY_ENCRYPTION_SECRET", () => {
    const r = preflight({ ...good, KEY_ENCRYPTION_SECRET: "" });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/KEY_ENCRYPTION_SECRET/)]);
  });

  it("warns on an unset TRUST_PROXY", () => {
    const r = preflight({ ...good, TRUST_PROXY: undefined });
    expect(r.warnings).toEqual([expect.stringMatching(/TRUST_PROXY/)]);
  });

  it("warns when account mail is off", () => {
    expect(preflight({ ...good, MAIL_PROVIDER: "off" }).warnings).toEqual([expect.stringMatching(/mail is off/i)]);
    expect(preflight({ ...good, MAIL_PROVIDER: undefined, MAIL_API_KEY: undefined }).warnings).toEqual([expect.stringMatching(/mail is off/i)]);
    expect(preflight({ ...good, MAIL_PROVIDER: undefined, MAIL_SMTP_URL: "smtp://u:p@mail.example.com:587" }).warnings).toEqual([]);
  });

  it("warns when the Telegram bot token is set without the webhook secret", () => {
    const r = preflight({ ...good, TELEGRAM_BOT_TOKEN: "123:abc" });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/TELEGRAM_WEBHOOK_SECRET/)]);
    expect(r.warnings[0]).not.toContain("123:abc");
    expect(preflight({ ...good, TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_WEBHOOK_SECRET: "  " }).warnings).toHaveLength(1);
    expect(preflight({ ...good, TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_WEBHOOK_SECRET: "s3cret" }).warnings).toEqual([]);
    expect(preflight({ ...good, TELEGRAM_WEBHOOK_SECRET: "s3cret" }).warnings).toEqual([]); // no bot, nothing to protect
  });

  it("warns when the public Dhan feed is on without the full DHAN login", () => {
    const r = preflight({ ...good, DHAN_PUBLIC_FEED_LICENSED: "true", DHAN_CLIENT_ID: "1", DHAN_PIN: "2" });
    expect(r.warnings).toEqual([expect.stringMatching(/DHAN_TOTP_SECRET is not set/)]);
    expect(preflight({ ...good, DHAN_PUBLIC_FEED_LICENSED: "true", DHAN_CLIENT_ID: "1", DHAN_PIN: "2", DHAN_TOTP_SECRET: "3" }).warnings).toEqual([]);
    expect(preflight({ ...good, DHAN_CLIENT_ID: "1" }).warnings).toEqual([]);
  });

  describe("API_BIND with TRUST_PROXY", () => {
    const warns = (r: { warnings: string[] }) => r.warnings.filter((w) => /API_BIND/.test(w));

    it("warns in production when TRUST_PROXY is set and the bind is 0.0.0.0", () => {
      const r = preflight({ ...good, API_BIND: "0.0.0.0" });
      expect(r.errors).toEqual([]);
      expect(warns(r)).toHaveLength(1);
      expect(warns(r)[0]).toMatch(/X-Forwarded-For/);
    });

    it("is silent for 127.0.0.1 and when API_BIND is unset", () => {
      expect(preflight({ ...good, API_BIND: "127.0.0.1" })).toEqual({ errors: [], warnings: [] });
      expect(preflight(good)).toEqual({ errors: [], warnings: [] });
    });

    it("is silent when TRUST_PROXY is unset (the header is ignored then)", () => {
      const { TRUST_PROXY: _unused, ...noProxy } = good;
      expect(warns(preflight({ ...noProxy, API_BIND: "0.0.0.0" }))).toEqual([]);
    });

    it("is silent outside production", () => {
      expect(preflight({ ...good, NODE_ENV: "development", API_BIND: "0.0.0.0" })).toEqual({ errors: [], warnings: [] });
    });
  });
});
