/** Optional channel configuration for server alerts (all from the environment). */
export interface AlertChannelSettings {
  /** Telegram bot token; the Telegram channel is off without it. */
  telegramBotToken?: string;
  /** Secret Telegram echoes in X-Telegram-Bot-Api-Secret-Token on webhook calls; the webhook route refuses everything without it. */
  telegramWebhookSecret?: string;
  /** The bot's @username shown in the link hint; read from the bot (getMe) when unset. */
  telegramBotName?: string;
  /** SMTP connection URL for nodemailer; the email channel is off without it. */
  smtpUrl?: string;
  smtpFrom: string;
}

export function alertSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): AlertChannelSettings {
  return {
    telegramBotToken: env.TELEGRAM_BOT_TOKEN || undefined,
    telegramWebhookSecret: env.TELEGRAM_WEBHOOK_SECRET?.trim() || undefined,
    telegramBotName: botUsername(env.TELEGRAM_BOT_NAME),
    smtpUrl: env.SMTP_URL || undefined,
    smtpFrom: env.SMTP_FROM || "Depthwise Alerts <alerts@localhost>",
  };
}

/** A Telegram username (5 to 32 letters, digits, underscores) with or without its @; anything else is ignored. */
function botUsername(raw: string | undefined): string | undefined {
  const name = raw?.trim().replace(/^@/, "");
  return name && /^[A-Za-z0-9_]{5,32}$/.test(name) ? name : undefined;
}
