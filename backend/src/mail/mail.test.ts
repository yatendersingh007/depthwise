import { describe, expect, it, vi } from "vitest";
import { DEFAULT_MAIL_FROM, mailSettingsFromEnv } from "./config.js";
import { createMailer, transportFor } from "./index.js";
import { passwordResetEmail, verifyEmailEmail } from "./templates.js";
import { consoleTransport, httpTransport, memoryTransport, offTransport, resendTransport, RESEND_URL } from "./transports.js";

const env = (vars: Record<string, string>) => vars as NodeJS.ProcessEnv;

describe("mail settings", () => {
  it("defaults to console in development and off in production", () => {
    expect(mailSettingsFromEnv(env({})).provider).toBe("console");
    const prod = mailSettingsFromEnv(env({ NODE_ENV: "production" }));
    expect(prod.provider).toBe("off");
    expect(prod.notes.join(" ")).toMatch(/email is off/);
  });

  it("uses SMTP when an SMTP URL is set and no provider is named", () => {
    const s = mailSettingsFromEnv(env({ SMTP_URL: "smtps://u:p@smtp.example.com", SMTP_FROM: "Alerts <a@example.com>" }));
    expect(s).toMatchObject({ provider: "smtp", smtpUrl: "smtps://u:p@smtp.example.com", from: "Alerts <a@example.com>" });
    expect(mailSettingsFromEnv(env({ MAIL_SMTP_URL: "smtp://mail", SMTP_URL: "smtp://other" })).smtpUrl).toBe("smtp://mail");
  });

  it("reads resend and http providers with their keys", () => {
    expect(mailSettingsFromEnv(env({ MAIL_PROVIDER: "Resend", MAIL_API_KEY: "re_1", MAIL_FROM: "TV <hi@example.com>" }))).toMatchObject({
      provider: "resend",
      apiKey: "re_1",
      from: "TV <hi@example.com>",
    });
    expect(mailSettingsFromEnv(env({ MAIL_PROVIDER: "http", MAIL_API_KEY: "k", MAIL_API_URL: "https://relay.example.com/send" })).provider).toBe("http");
  });

  it("falls back when a provider is missing its key, URL or name is unknown", () => {
    const noKey = mailSettingsFromEnv(env({ MAIL_PROVIDER: "resend", NODE_ENV: "production" }));
    expect(noKey.provider).toBe("off");
    expect(noKey.notes[0]).toMatch(/MAIL_API_KEY/);
    expect(mailSettingsFromEnv(env({ MAIL_PROVIDER: "http", MAIL_API_KEY: "k" })).provider).toBe("console");
    expect(mailSettingsFromEnv(env({ MAIL_PROVIDER: "smtp" })).provider).toBe("console");
    expect(mailSettingsFromEnv(env({ MAIL_PROVIDER: "pigeon" })).notes[0]).toMatch(/unknown/);
    // Blank values count as unset.
    expect(mailSettingsFromEnv(env({ MAIL_PROVIDER: "", MAIL_FROM: " " })).from).toBe(DEFAULT_MAIL_FROM);
  });

  it("requires https for the generic API in production and never logs links there", () => {
    const http = mailSettingsFromEnv(env({ NODE_ENV: "production", MAIL_PROVIDER: "http", MAIL_API_KEY: "k", MAIL_API_URL: "http://relay" }));
    expect(http.provider).toBe("off");
    const con = mailSettingsFromEnv(env({ NODE_ENV: "production", MAIL_PROVIDER: "console" }));
    expect(con.provider).toBe("off");
    expect(con.notes.join(" ")).toMatch(/would print reset links/);
    // A provider that falls back in production lands on off, never console.
    expect(mailSettingsFromEnv(env({ NODE_ENV: "production", MAIL_PROVIDER: "smtp" })).provider).toBe("off");
  });

  it("builds the matching transport", () => {
    expect(transportFor(mailSettingsFromEnv(env({}))).name).toBe("console");
    expect(transportFor(mailSettingsFromEnv(env({ MAIL_PROVIDER: "resend", MAIL_API_KEY: "k" }))).name).toBe("resend");
    expect(transportFor(mailSettingsFromEnv(env({ MAIL_PROVIDER: "smtp", MAIL_SMTP_URL: "smtp://localhost:2525" }))).name).toBe("smtp");
    expect(transportFor(mailSettingsFromEnv(env({ NODE_ENV: "production" }))).name).toBe("off");
  });
});

const message = { to: "a@example.com", subject: "Hi", text: "Body", html: "<p>Body</p>" };

describe("transports", () => {
  it("posts to Resend with a bearer key", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    await resendTransport("re_key", fetchImpl as typeof fetch).send({ ...message, from: "TV <hi@example.com>" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RESEND_URL);
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer re_key");
    expect(JSON.parse(String(init.body))).toEqual({ from: "TV <hi@example.com>", to: ["a@example.com"], subject: "Hi", text: "Body", html: "<p>Body</p>" });
  });

  it("posts to a generic HTTPS API and surfaces short provider errors", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response("bad\n  sender", { status: 422 }));
    const t = httpTransport("https://relay.example.com/send", "k", fetchImpl as typeof fetch);
    await expect(t.send({ ...message, from: "f@example.com" })).rejects.toThrow("Mail API answered 422: bad sender");
    expect(fetchImpl.mock.calls[0][0]).toBe("https://relay.example.com/send");
  });

  it("prints to the log in console mode and refuses in off mode", async () => {
    const lines: string[] = [];
    await consoleTransport((l) => lines.push(l)).send({ ...message, from: "f@example.com" });
    expect(lines.join("\n")).toContain("to=a@example.com");
    expect(lines.join("\n")).toContain("[mail] | Body");
    await expect(offTransport().send({ ...message, from: "f" })).rejects.toThrow(/not configured/);
  });
});

describe("mailer", () => {
  it("adds the sender, never throws and reports failures", async () => {
    const memory = memoryTransport();
    const ok = createMailer(memory, "TV <hi@example.com>");
    expect(await ok.send(message)).toEqual({ ok: true });
    expect(memory.sent[0].from).toBe("TV <hi@example.com>");
    expect(ok.enabled).toBe(true);

    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const off = createMailer(offTransport(), "x");
    expect(off.enabled).toBe(false);
    const res = await off.send({ ...message, text: "secret link #token=abc" });
    expect(res.ok).toBe(false);
    expect(errors.mock.calls.flat().join(" ")).not.toContain("#token=abc");
    errors.mockRestore();
  });
});

describe("templates", () => {
  it("puts the link in text and HTML and drops markup from the display name", () => {
    const link = "https://app.example.com/reset-password#token=abc_DEF-123";
    const m = passwordResetEmail("a@example.com", '<img src=x onerror="1">', link, 30);
    expect(m.text).toContain(link);
    expect(m.text).toContain("30 minutes");
    expect(m.html).toContain(link);
    expect(m.html).not.toContain("<img");
    expect(m.html).not.toContain("&lt;img"); // stripped before escaping, so neither form carries the tag
    expect(m.text).not.toContain("<img");

    const v = verifyEmailEmail("a@example.com", "\u0007\u0007", "https://app.example.com/verify-email#token=x", 24);
    expect(v.text).toContain("Hi there,");
    expect(v.text).toContain("24 hours");
    expect(v.subject).toMatch(/Confirm/);
  });
});
