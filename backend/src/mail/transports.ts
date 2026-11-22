import nodemailer from "nodemailer";
import type { MailMessage, MailTransport } from "./types.js";

type Outgoing = MailMessage & { from: string };
type FetchLike = typeof fetch;

/** Development default: prints the email, so reset and confirmation links can be clicked from the log. */
export function consoleTransport(log: (line: string) => void = console.log): MailTransport {
  return {
    name: "console",
    async send(m) {
      log(`[mail] (console) to=${m.to} from=${m.from}\n[mail] subject: ${m.subject}\n${m.text.replace(/^/gm, "[mail] | ")}`);
    },
  };
}

/** No mail provider in production: nothing leaves the server, and the link is never logged. */
export function offTransport(): MailTransport {
  return {
    name: "off",
    async send() {
      throw new Error("email is not configured on this server (set MAIL_PROVIDER)");
    },
  };
}

/** Keeps every message in memory (tests). */
export function memoryTransport(): MailTransport & { sent: Outgoing[] } {
  const sent: Outgoing[] = [];
  return {
    name: "memory",
    sent,
    async send(m) {
      sent.push(m);
    },
  };
}

const TIMEOUT_MS = 10_000;

async function postJson(fetchImpl: FetchLike, url: string, apiKey: string, body: unknown, what: string) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    // Provider error bodies can echo the request; keep only a short, single-line excerpt.
    const detail = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
    throw new Error(`${what} answered ${res.status}${detail ? `: ${detail}` : ""}`);
  }
}

export const RESEND_URL = "https://api.resend.com/emails";

/** Resend's REST API (https://resend.com/docs/api-reference/emails/send-email). */
export function resendTransport(apiKey: string, fetchImpl: FetchLike = fetch, url = RESEND_URL): MailTransport {
  return {
    name: "resend",
    send: (m) =>
      postJson(fetchImpl, url, apiKey, { from: m.from, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}) }, "Resend"),
  };
}

/**
 * Any HTTPS mail API that accepts `POST {from, to, subject, text, html}` with a bearer key
 * (MAIL_API_URL), e.g. a small relay in front of your provider.
 */
export function httpTransport(url: string, apiKey: string, fetchImpl: FetchLike = fetch): MailTransport {
  return {
    name: "http",
    send: (m) => postJson(fetchImpl, url, apiKey, { from: m.from, to: m.to, subject: m.subject, text: m.text, html: m.html }, "Mail API"),
  };
}

/** SMTP through nodemailer (already a dependency for alert mail), e.g. smtps://user:pass@smtp.example.com. */
export function smtpTransport(smtpUrl: string): MailTransport {
  const transport = nodemailer.createTransport(smtpUrl);
  return {
    name: "smtp",
    async send(m) {
      await transport.sendMail({ from: m.from, to: m.to, subject: m.subject, text: m.text, html: m.html });
    },
  };
}
