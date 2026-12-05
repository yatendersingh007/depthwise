export const MAIL_PROVIDERS = ["console", "resend", "http", "smtp", "off"] as const;
export type MailProvider = (typeof MAIL_PROVIDERS)[number];

export interface MailSettings {
  provider: MailProvider;
  from: string;
  apiKey?: string;
  /** Endpoint for the generic "http" provider. */
  apiUrl?: string;
  smtpUrl?: string;
  /** Why the provider was chosen or downgraded, logged once when the mailer starts. */
  notes: string[];
}

export const DEFAULT_MAIL_FROM = "Depthbeam <no-reply@localhost>";

const blank = (v: string | undefined) => (v && v.trim() !== "" ? v.trim() : undefined);

/**
 * Account mail settings from the environment:
 * - MAIL_PROVIDER: console | resend | http | smtp | off. Unset: smtp when MAIL_SMTP_URL or SMTP_URL
 *   is set, otherwise console in development and off in production (links are never logged there).
 * - MAIL_API_KEY: key for resend / http. MAIL_API_URL: endpoint for http.
 * - MAIL_SMTP_URL (falls back to SMTP_URL, which alert mail already uses).
 * - MAIL_FROM (falls back to SMTP_FROM).
 * A provider missing its key or URL falls back to off (production) or console (development).
 */
export function mailSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): MailSettings {
  const isProd = env.NODE_ENV === "production";
  const notes: string[] = [];
  const apiKey = blank(env.MAIL_API_KEY);
  const apiUrl = blank(env.MAIL_API_URL);
  const smtpUrl = blank(env.MAIL_SMTP_URL) ?? blank(env.SMTP_URL);
  const from = blank(env.MAIL_FROM) ?? blank(env.SMTP_FROM) ?? DEFAULT_MAIL_FROM;
  const fallback: MailProvider = isProd ? "off" : "console";

  const requested = blank(env.MAIL_PROVIDER)?.toLowerCase();
  let provider: MailProvider;
  if (requested === undefined) provider = smtpUrl ? "smtp" : fallback;
  else if ((MAIL_PROVIDERS as readonly string[]).includes(requested)) provider = requested as MailProvider;
  else {
    notes.push(`unknown MAIL_PROVIDER "${requested}"; using ${fallback}`);
    provider = fallback;
  }

  const missing =
    (provider === "resend" && !apiKey && "MAIL_API_KEY") ||
    (provider === "http" && (!apiKey || !apiUrl) && "MAIL_API_KEY and MAIL_API_URL") ||
    (provider === "smtp" && !smtpUrl && "MAIL_SMTP_URL (or SMTP_URL)");
  if (missing) {
    notes.push(`MAIL_PROVIDER=${provider} needs ${missing}; using ${fallback}`);
    provider = fallback;
  }
  if (provider === "http" && apiUrl && !apiUrl.startsWith("https://") && isProd) {
    notes.push("MAIL_API_URL must be https:// in production; using off");
    provider = "off";
  }
  if (isProd && provider === "console") {
    // The console transport prints whole messages, single-use reset links included. Never in production.
    notes.push("MAIL_PROVIDER=console would print reset links to the log in production; using off");
    provider = "off";
  }
  if (isProd && provider === "off") notes.push("email is off: password reset and email confirmation links can't be sent");
  if (isProd && from === DEFAULT_MAIL_FROM && provider !== "off") notes.push("set MAIL_FROM to an address on your sending domain");

  return { provider, from, apiKey, apiUrl, smtpUrl, notes };
}
