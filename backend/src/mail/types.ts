/** One outgoing email. `text` is always sent; `html` is optional and sent alongside it. */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Where account mail goes. Each transport throws on failure; `Mailer` turns that into a result. */
export interface MailTransport {
  /** "console" | "resend" | "http" | "smtp" | "off" | "memory" (tests). */
  readonly name: string;
  send(message: MailMessage & { from: string }): Promise<void>;
}

export type MailResult = { ok: true } | { ok: false; error: string };

export interface Mailer {
  /** The transport's name, for logs and health output. */
  readonly provider: string;
  /** False when the server has no way to send mail ("off"), so routes can say so instead of pretending. */
  readonly enabled: boolean;
  /** Sends `message`; never throws. Failures are logged without the message body (it can hold a link). */
  send(message: MailMessage): Promise<MailResult>;
}
