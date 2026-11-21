/** Optional channel configuration for server alerts (all from the environment). */
export interface AlertChannelSettings {
  /** Telegram bot token; the Telegram channel is off without it. */
  telegramBotToken?: string;
  /** SMTP connection URL for nodemailer; the email channel is off without it. */
  smtpUrl?: string;
  smtpFrom: string;
}

export function alertSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): AlertChannelSettings {
  return {
    telegramBotToken: env.TELEGRAM_BOT_TOKEN || undefined,
    smtpUrl: env.SMTP_URL || undefined,
    smtpFrom: env.SMTP_FROM || "TradeView Alerts <alerts@localhost>",
  };
}
