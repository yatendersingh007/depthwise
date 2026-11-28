/** Wording for the Telegram link flow (the server issues a code; the user sends it to the bot). */

/** What the user sends the bot. */
export const linkCommand = (code: string) => `/start ${code}`;

/** "Send /start CODE to @botname", or to "the bot" when its name is unknown. */
export const linkInstruction = (code: string, bot: string | null) => `Send ${linkCommand(code)} to ${bot ? `@${bot}` : "the bot"}`;

/** Shown once for a user whose saved chat id was cleared by the server update. */
export const LINK_AGAIN_NOTICE = "Link Telegram again to keep getting alerts there";

export const linkStatus = (linked: boolean) => (linked ? "Linked" : "Not linked");

/** Whole minutes left on a code, at least 1 while it is valid and 0 once it is not. */
export const minutesLeft = (expiresAt: number, now: number) => (expiresAt <= now ? 0 : Math.max(1, Math.ceil((expiresAt - now) / 60_000)));
