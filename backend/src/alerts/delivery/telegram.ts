import type { Delivery } from "../repo.js";

const TELEGRAM_API = "https://api.telegram.org";

/** The fetch Telegram calls go through; tests pass a fake. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "status" | "json">>;

/** Sends a plain-text message through the bot in TELEGRAM_BOT_TOKEN to a chat the user configured. */
export async function sendTelegram(token: string, chatId: string, text: string, fetchImpl: FetchLike = fetch): Promise<Delivery> {
  try {
    const res = await fetchImpl(`${TELEGRAM_API}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return { ok: true, attempts: 1, status: res.status };
    const body = (await res.json().catch(() => null)) as { description?: string } | null;
    return { ok: false, attempts: 1, status: res.status, error: body?.description ?? `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, attempts: 1, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The bot's @username, for the "message the bot" hint in the UI; null when it cannot be read. */
export async function telegramBotName(token: string, fetchImpl: FetchLike = fetch): Promise<string | null> {
  try {
    const res = await fetchImpl(`${TELEGRAM_API}/bot${token}/getMe`, { signal: AbortSignal.timeout(5000) });
    const body = (await res.json()) as { ok?: boolean; result?: { username?: string } };
    return body.ok ? (body.result?.username ?? null) : null;
  } catch {
    return null;
  }
}
