import type { AppContext } from "../context.js";
import { mailSettingsFromEnv, type MailSettings } from "./config.js";
import { consoleTransport, httpTransport, offTransport, resendTransport, smtpTransport } from "./transports.js";
import type { MailMessage, Mailer, MailResult, MailTransport } from "./types.js";

export type { MailMessage, Mailer, MailResult, MailTransport } from "./types.js";
export { mailSettingsFromEnv, type MailSettings } from "./config.js";
export { consoleTransport, memoryTransport } from "./transports.js";

/** The transport for `settings`. */
export function transportFor(settings: MailSettings): MailTransport {
  switch (settings.provider) {
    case "console":
      return consoleTransport();
    case "resend":
      return resendTransport(settings.apiKey!);
    case "http":
      return httpTransport(settings.apiUrl!, settings.apiKey!);
    case "smtp":
      return smtpTransport(settings.smtpUrl!);
    case "off":
      return offTransport();
  }
}

/** Wraps a transport so sends never throw and failures are logged without the body. */
export function createMailer(transport: MailTransport, from: string): Mailer {
  return {
    provider: transport.name,
    enabled: transport.name !== "off",
    async send(message: MailMessage): Promise<MailResult> {
      try {
        await transport.send({ ...message, from });
        return { ok: true };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        console.error(`[mail] ${transport.name}: "${message.subject}" was not sent: ${error}`);
        return { ok: false, error };
      }
    },
  };
}

/** A mailer from the environment (see mailSettingsFromEnv), logging how it was configured. */
export function mailerFromEnv(env: NodeJS.ProcessEnv = process.env): Mailer {
  const settings = mailSettingsFromEnv(env);
  for (const note of settings.notes) console.warn(`[mail] ${note}`);
  return createMailer(transportFor(settings), settings.from);
}

/** The app's mailer: `ctx.mail` when set (tests, index.ts), otherwise built from the environment on first use. */
export function mailerFor(ctx: AppContext): Mailer {
  ctx.mail ??= mailerFromEnv();
  return ctx.mail;
}
