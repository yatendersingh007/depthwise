import { afterEach, describe, expect, it, vi } from "vitest";
import { startTestApp, type TestClient } from "../test/harness.js";
import { alertSettingsFromEnv } from "./config.js";
import type { FetchLike } from "./delivery/telegram.js";
import { alertsRepo } from "./repo.js";
import { alertService } from "./service.js";
import {
  CHAT_ATTEMPTS_PER_WINDOW,
  handleTelegramUpdate,
  INVALID_REPLY,
  LINK_CODE_TTL_MS,
  LINKED_REPLY,
  MAX_CODE_ATTEMPTS,
  telegramLinks,
} from "./telegramLink.js";

/**
 * Security S2: a Telegram chat id is never taken from the client. It is stored only from a bot update
 * that carries a valid one-time code, in a private chat. Everything here is offline: Telegram's HTTP
 * is a fake fetch, and updates are delivered the way the webhook or polling loop would.
 */
let app: Awaited<ReturnType<typeof startTestApp>>;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close().catch(() => {}); // already closed by the last test that ran no app
});

const SECRET = "hook-secret_123";
const TOKEN = "123456:BOT-TOKEN-VALUE";

interface Sent {
  url: string;
  chat_id: string;
  text: string;
}

/** Fake Telegram: records sendMessage calls; `hang` makes them never answer. */
function fakeTelegram(hang = false) {
  const sent: Sent[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (url.endsWith("/getMe")) return { ok: true, status: 200, json: async () => ({ ok: true, result: { username: "from_getme_bot" } }) };
    const body = JSON.parse(String(init.body)) as { chat_id: string; text: string };
    sent.push({ url, chat_id: body.chat_id, text: body.text });
    if (hang) return new Promise<never>(() => {});
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  return { sent, fetchImpl };
}

async function setup(over: { botName?: string; hang?: boolean; secret?: string | null } = {}) {
  const tg = fakeTelegram(over.hang);
  app = await startTestApp(
    {},
    {
      settings: {
        telegramBotToken: TOKEN,
        telegramWebhookSecret: over.secret === null ? undefined : (over.secret ?? SECRET),
        telegramBotName: over.botName,
        smtpFrom: "x",
      },
      transports: { telegramFetch: tg.fetchImpl },
    },
  );
  const c = app.client();
  const reg = await c.register();
  // Link codes are only made for accounts whose email is proven (SEC2).
  app.ctx.repos.users.markEmailVerified(reg.body.user.id);
  return { c, userId: reg.body.user.id as string, tg };
}

const update = (text: string, chat: { id?: unknown; type?: unknown } = { id: 555, type: "private" }) => ({ update_id: 1, message: { text, chat } });
const webhook = (body: unknown, headers: Record<string, string> = { "x-telegram-bot-api-secret-token": SECRET }) =>
  fetch(`${app.base}/api/alerts/telegram/webhook`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const chatOf = async (c: TestClient): Promise<string | null> => (await c.get("/api/alerts/channels")).body.config.telegramChatId;
const newCode = async (c: TestClient): Promise<string> => (await c.post("/api/alerts/telegram/link-code")).body.code;

describe("a pasted chat id (the finding)", () => {
  it("is refused: PUT /api/alerts/channels cannot set one, only the link flow can", async () => {
    const { c } = await setup();
    for (const telegramChatId of ["424242", "@somechannel", "", 424242]) {
      const res = await c.put("/api/alerts/channels", { telegramChatId });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("telegram_link_required");
      expect(res.body.error).toMatch(/link code/i);
    }
    expect(await chatOf(c)).toBeNull();
  });

  it("still accepts null, which unlinks", async () => {
    const { c, userId } = await setup();
    alertsRepo(app.ctx.db).linkTelegram(userId, "555");
    expect(await chatOf(c)).toBe("555");
    const res = await c.put("/api/alerts/channels", { telegramChatId: null });
    expect(res.status).toBe(200);
    expect(res.body.config.telegramChatId).toBeNull();
  });
});

describe("POST /api/alerts/telegram/link-code", () => {
  it("is refused with 403 email_unverified while the account email is unproven, and makes no code (SEC2)", async () => {
    const { c, userId } = await setup();
    app.ctx.db.prepare("UPDATE users SET email_verified_at = NULL WHERE id = ?").run(userId);
    const res = await c.post("/api/alerts/telegram/link-code");
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("email_unverified");
    expect(res.body.error).toMatch(/confirm your email/i);
    expect(res.body.error).not.toMatch(/[\u2013\u2014]/);
    expect(app.ctx.db.prepare("SELECT count(*) AS n FROM telegram_link_codes").get()).toEqual({ n: 0 });
    app.ctx.repos.users.markEmailVerified(userId);
    expect((await c.post("/api/alerts/telegram/link-code")).status).toBe(200);
  });

  it("needs a signed-in user and a configured bot", async () => {
    const { c } = await setup();
    expect((await app.client().post("/api/alerts/telegram/link-code")).status).toBe(401);
    await app.close();
    app = await startTestApp({}, { settings: { smtpFrom: "x" } });
    const other = app.client();
    app.ctx.repos.users.markEmailVerified((await other.register()).body.user.id);
    expect((await other.post("/api/alerts/telegram/link-code")).status).toBe(400);
    void c;
  });

  it("returns a high entropy code once, valid for about ten minutes, and stores only a hash", async () => {
    const { c } = await setup({ botName: "depthwise_bot" });
    const before = Date.now();
    const res = await c.post("/api/alerts/telegram/link-code");
    expect(res.status).toBe(200);
    const { code, expiresAt, bot } = res.body as { code: string; expiresAt: number; bot: string };
    expect(code).toMatch(/^[A-Za-z0-9_-]{33}$/);
    expect(bot).toBe("depthwise_bot");
    expect(expiresAt - before).toBeGreaterThan(LINK_CODE_TTL_MS - 5_000);
    expect(expiresAt - before).toBeLessThanOrEqual(LINK_CODE_TTL_MS + 5_000);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const rows = app.ctx.db.prepare("SELECT * FROM telegram_link_codes").all() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(code);
    expect(String(rows[0].code_hash)).toMatch(/^[0-9a-f]{64}$/);

    const other = await newCode(c);
    expect(other).not.toBe(code);
  });

  it("allows 5 codes per 10 minutes per user, then answers 429", async () => {
    const { c } = await setup();
    for (let i = 0; i < 5; i++) expect((await c.post("/api/alerts/telegram/link-code")).status).toBe(200);
    const res = await c.post("/api/alerts/telegram/link-code");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    const second = app.client();
    app.ctx.repos.users.markEmailVerified((await second.register("second@example.com", "correct horse battery")).body.user.id);
    expect((await second.post("/api/alerts/telegram/link-code")).status).toBe(200);
  });

  it("uses the name from the bot (getMe) when TELEGRAM_BOT_NAME is not set", async () => {
    const { c } = await setup();
    expect((await c.post("/api/alerts/telegram/link-code")).body.bot).toBe("from_getme_bot");
  });

  it("a newer code replaces the older one", async () => {
    const { c, userId } = await setup();
    const first = await newCode(c);
    const second = await newCode(c);
    const { links } = alertService(app.ctx).telegram;
    expect(links.redeem(first, "555").status).toBe("invalid");
    expect(links.redeem(second, "555")).toEqual({ status: "linked", userId });
  });
});

describe("the webhook", () => {
  it("links the private chat that sends /start CODE, replies, and burns the code", async () => {
    const { c, tg } = await setup();
    const code = await newCode(c);
    const res = await webhook(update(`/start ${code}`));
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(tg.sent).toHaveLength(1));
    expect(await chatOf(c)).toBe("555");
    expect(tg.sent[0]).toMatchObject({ chat_id: "555", text: LINKED_REPLY });
    expect(tg.sent[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);

    // The same code again (a redelivered update, or a second chat) links nothing.
    await webhook(update(`/start ${code}`, { id: 777, type: "private" }));
    await vi.waitFor(() => expect(tg.sent).toHaveLength(2));
    expect(tg.sent[1]).toMatchObject({ chat_id: "777", text: INVALID_REPLY });
    expect(await chatOf(c)).toBe("555");
  });

  it("accepts the /start@botname form and links the chat of message.chat.id", async () => {
    const { c } = await setup();
    const code = await newCode(c);
    await webhook({ update_id: 9, message: { text: `/start@depthwise_bot ${code}`, from: { id: 1 }, chat: { id: 31337, type: "private" } } });
    expect(await chatOf(c)).toBe("31337");
  });

  it("answers 401 without the secret header, with a wrong one, and always when no secret is configured", async () => {
    const { c } = await setup();
    const code = await newCode(c);
    const body = update(`/start ${code}`);
    expect((await webhook(body, {})).status).toBe(401);
    expect((await webhook(body, { "x-telegram-bot-api-secret-token": "wrong" })).status).toBe(401);
    expect((await webhook(body, { "x-telegram-bot-api-secret-token": SECRET + "x" })).status).toBe(401);
    expect(await chatOf(c)).toBeNull();

    await app.close();
    const open = await setup({ secret: null });
    const openCode = await newCode(open.c);
    expect((await webhook(update(`/start ${openCode}`), {})).status).toBe(401);
    expect((await webhook(update(`/start ${openCode}`), { "x-telegram-bot-api-secret-token": "" })).status).toBe(401);
    expect(await chatOf(open.c)).toBeNull();
  });

  it("answers 200 at once even while the reply message is stuck, and the link is already stored", async () => {
    const { c } = await setup({ hang: true });
    const code = await newCode(c);
    const res = await webhook(update(`/start ${code}`));
    expect(res.status).toBe(200);
    expect(await chatOf(c)).toBe("555");
  });

  it("ignores garbage with 200", async () => {
    await setup();
    for (const body of [{}, { update_id: 1 }, { message: null }, { message: { text: 5 } }, []]) expect((await webhook(body)).status).toBe(200);
  });

  it("never logs the code or the bot token", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const { c } = await setup();
    const code = await newCode(c);
    await webhook(update(`/start ${code}`));
    await webhook(update(`/start ${code.slice(0, 11)}${"a".repeat(22)}`));
    await vi.waitFor(async () => expect(await chatOf(c)).toBe("555"));
    const logged = spies.flatMap((s) => s.mock.calls).map((a) => a.map(String).join(" ")).join("\n");
    expect(logged).not.toContain(code);
    expect(logged).not.toContain(TOKEN);
  });
});

describe("handleTelegramUpdate", () => {
  async function unit() {
    const { c, userId } = await setup();
    const repo = alertsRepo(app.ctx.db);
    let t = 1_000_000;
    const clock = { now: () => t, advance: (ms: number) => void (t += ms) };
    const links = telegramLinks(app.ctx.db, repo, { now: clock.now });
    const sent: Array<{ chatId: string; text: string }> = [];
    const deps = { links, send: async (chatId: string, text: string) => void sent.push({ chatId, text }) };
    const make = () => {
      const made = links.create(userId);
      if (!("code" in made)) throw new Error("rate limited");
      return made.code;
    };
    return { c, userId, repo, links, sent, deps, clock, make };
  }

  it("takes the chat id from message.chat.id only, in a private chat only", async () => {
    const u = await unit();
    const code = u.make();
    for (const type of ["group", "supergroup", "channel", "sender", undefined]) {
      expect(await handleTelegramUpdate(update(`/start ${code}`, { id: 555, type }), u.deps)).toEqual({ status: "ignored" });
    }
    // A negative id (group or channel) and a non-number id are not a private chat either.
    expect(await handleTelegramUpdate(update(`/start ${code}`, { id: -100123, type: "private" }), u.deps)).toEqual({ status: "ignored" });
    expect(await handleTelegramUpdate(update(`/start ${code}`, { id: "555", type: "private" }), u.deps)).toEqual({ status: "ignored" });
    // A chat id smuggled in the text is not used.
    expect(await handleTelegramUpdate(update(`/start ${code} 999`), u.deps)).toEqual({ status: "ignored" });
    expect(await u.repo.channels(u.userId).telegramChatId).toBeNull();
    expect(u.sent).toHaveLength(0);
    // None of that spent the code.
    expect(await handleTelegramUpdate(update(`/start ${code}`, { id: 42, type: "private" }), u.deps)).toEqual({ status: "linked", userId: u.userId });
    expect(u.repo.channels(u.userId).telegramChatId).toBe("42");
    expect(u.sent).toEqual([{ chatId: "42", text: LINKED_REPLY }]);
  });

  it("ignores other update kinds and other commands", async () => {
    const u = await unit();
    const code = u.make();
    const chat = { id: 555, type: "private" };
    for (const bad of [
      { edited_message: { text: `/start ${code}`, chat } },
      { channel_post: { text: `/start ${code}`, chat } },
      { callback_query: { data: `/start ${code}` } },
      update(code),
      update(`/help ${code}`),
      update(`hello /start ${code}`),
      update("/start"),
      null,
      "text",
    ]) {
      expect(await handleTelegramUpdate(bad, u.deps)).toEqual({ status: "ignored" });
    }
    expect(u.sent).toHaveLength(0);
  });

  it("refuses an expired code", async () => {
    const u = await unit();
    const code = u.make();
    u.clock.advance(LINK_CODE_TTL_MS + 1);
    expect(await handleTelegramUpdate(update(`/start ${code}`), u.deps)).toEqual({ status: "invalid" });
    expect(u.sent).toEqual([{ chatId: "555", text: INVALID_REPLY }]);
    expect(u.repo.channels(u.userId).telegramChatId).toBeNull();
    expect(app.ctx.db.prepare("SELECT count(*) AS n FROM telegram_link_codes").get()).toEqual({ n: 0 });
  });

  it("burns a code after too many wrong guesses at it, even for the right code afterwards", async () => {
    const u = await unit();
    const code = u.make();
    const selector = code.slice(0, 11);
    for (let i = 0; i < MAX_CODE_ATTEMPTS; i++) {
      // Different chats, so the per-chat cap is not what stops this.
      expect(u.links.redeem(`${selector}${"b".repeat(21)}${i}`, String(1000 + i))).toEqual({ status: "invalid" });
    }
    expect(u.links.redeem(code, "555")).toEqual({ status: "invalid" });
    expect(u.repo.channels(u.userId).telegramChatId).toBeNull();
  });

  it("caps attempts per chat, right or wrong, then goes silent", async () => {
    const u = await unit();
    const code = u.make();
    for (let i = 0; i < CHAT_ATTEMPTS_PER_WINDOW; i++) expect(u.links.redeem(`${"z".repeat(33)}`, "555").status).toBe("invalid");
    expect(u.links.redeem(code, "555")).toEqual({ status: "limited" });
    expect(await handleTelegramUpdate(update(`/start ${code}`), u.deps)).toEqual({ status: "limited" });
    expect(u.sent).toHaveLength(0); // no reply: the bot is not a relay for a chat that is guessing
    // Another chat is not affected, and the code is still good.
    expect(u.links.redeem(code, "556")).toEqual({ status: "linked", userId: u.userId });
    // The window ends.
    u.clock.advance(11 * 60_000);
    expect(u.links.redeem("z".repeat(33), "555")).toEqual({ status: "invalid" });
  });

  it("a code cannot be used before it exists or with a changed character", async () => {
    const u = await unit();
    const code = u.make();
    const flipped = code.slice(0, -1) + (code.endsWith("A") ? "B" : "A");
    expect(u.links.redeem(flipped, "555")).toEqual({ status: "invalid" });
    expect(u.links.redeem(code.slice(0, 32), "555")).toEqual({ status: "invalid" });
    expect(u.links.redeem(`${code}x`, "555")).toEqual({ status: "invalid" });
    expect(u.links.redeem(code, "555")).toEqual({ status: "linked", userId: u.userId });
  });

  it("unlinking forgets the pending codes", async () => {
    const { c } = await setup();
    const code = await newCode(c);
    expect((await c.put("/api/alerts/channels", { telegramChatId: null })).status).toBe(200);
    expect(alertService(app.ctx).telegram.links.redeem(code, "555")).toEqual({ status: "invalid" });
  });
});

describe("settings from the environment", () => {
  it("reads the webhook secret and a clean bot name", () => {
    expect(alertSettingsFromEnv({ TELEGRAM_WEBHOOK_SECRET: " s3cret ", TELEGRAM_BOT_NAME: "@Depthbeam_Bot" })).toMatchObject({ telegramWebhookSecret: "s3cret", telegramBotName: "Depthbeam_Bot" });
    expect(alertSettingsFromEnv({ TELEGRAM_BOT_NAME: "not a name!" }).telegramBotName).toBeUndefined();
    expect(alertSettingsFromEnv({}).telegramWebhookSecret).toBeUndefined();
  });
});

describe("the one-time notice after the migration cleared a chat id", () => {
  const flag = (userId: string) => (app.ctx.db.prepare("SELECT telegram_cleared AS n FROM alert_channels WHERE user_id = ?").get(userId) as { n: number }).n;

  it("is reported by GET /channels until the user links again", async () => {
    const { c, userId } = await setup();
    expect((await c.get("/api/alerts/channels")).body.config.telegramCleared).toBe(false);
    app.ctx.db.prepare("UPDATE alert_channels SET telegram_cleared = 1 WHERE user_id = ?").run(userId);
    expect((await c.get("/api/alerts/channels")).body.config).toMatchObject({ telegramChatId: null, telegramCleared: true });
    // Other settings changes do not dismiss it.
    expect((await c.put("/api/alerts/channels", { webhookUrl: "https://hooks.example.com/x" })).body.config.telegramCleared).toBe(true);

    const code = await newCode(c);
    await webhook(update(`/start ${code}`));
    expect((await c.get("/api/alerts/channels")).body.config).toMatchObject({ telegramChatId: "555", telegramCleared: false });
    expect(flag(userId)).toBe(0);
  });

  it("is dismissed by unlinking", async () => {
    const { c, userId } = await setup();
    await c.get("/api/alerts/channels");
    app.ctx.db.prepare("UPDATE alert_channels SET telegram_cleared = 1 WHERE user_id = ?").run(userId);
    const res = await c.put("/api/alerts/channels", { telegramChatId: null });
    expect(res.body.config.telegramCleared).toBe(false);
  });
});
