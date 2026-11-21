import nodemailer from "nodemailer";
import type { Delivery } from "../repo.js";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/** A mailer for SMTP_URL (e.g. smtps://user:pass@smtp.example.com) that sends from `from`. */
export function createMailer(smtpUrl: string, from: string) {
  const transport = nodemailer.createTransport(smtpUrl);
  return async (m: EmailMessage): Promise<Delivery> => {
    try {
      await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text });
      return { ok: true, attempts: 1 };
    } catch (err) {
      return { ok: false, attempts: 1, error: err instanceof Error ? err.message : String(err) };
    }
  };
}

export type Mailer = ReturnType<typeof createMailer>;
