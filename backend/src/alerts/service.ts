import { klineStream } from "../binance/stream.js";
import type { Interval } from "../config.js";
import type { AppContext } from "../context.js";
import { feedStamp, getAdapter } from "../exchanges/index.js";
import { limitsFor } from "../plans.js";
import { isKnownSymbol } from "../exchanges/known.js";
import { parseMarketRef } from "../exchanges/symbols.js";
import { cachedKlines } from "../providers/candleCache.js";
import { subscribeStream } from "../ws/hub.js";
import { alertSettingsFromEnv, type AlertChannelSettings } from "./config.js";
import type { Mailer } from "./delivery/email.js";
import { createNotifier, type Notifier, type NotifierDeps } from "./delivery/index.js";
import type { WebhookOptions } from "./delivery/webhook.js";
import { AlertEngine, type EngineDeps } from "./engine.js";
import { alertsRepo, type AlertsRepo } from "./repo.js";
import { sendTelegram } from "./delivery/telegram.js";
import { handleTelegramUpdate, telegramLinks, type TelegramLinks, type UpdateOutcome } from "./telegramLink.js";

/** Everything the alert routes and engine share for one AppContext. */
export interface AlertService {
  repo: AlertsRepo;
  notifier: Notifier;
  engine: AlertEngine;
  settings: AlertChannelSettings;
  /** The network transports tests replace (Telegram's fetch, the Web Push sender). */
  transports: NonNullable<NotifierDeps["transports"]>;
  /** One-time Telegram link codes, and the handler both the webhook and the dev polling loop feed bot updates to. */
  telegram: { links: TelegramLinks; handleUpdate: (update: unknown) => Promise<UpdateOutcome> };
  /** Whether Binance spot lists the symbol (fails open while the listing is unavailable). */
  knownSymbol: (symbol: string) => Promise<boolean>;
  /**
   * After a plan change: pauses the newest active alerts above the plan's active limit (reason
   * `plan_limit`, nothing deleted) and disarms them in the engine. Never resumes anything, so an
   * upgrade changes nothing. Returns the ids paused.
   */
  enforcePlanLimit: (userId: string) => string[];
}

const services = new WeakMap<AppContext, AlertService>();

export interface AlertServiceOptions {
  settings?: AlertChannelSettings;
  webhook?: WebhookOptions;
  mailer?: Mailer;
  transports?: NotifierDeps["transports"];
  /** Replaces the venue symbol check (tests). */
  knownSymbol?: AlertService["knownSymbol"];
  /** Overrides engine dependencies such as the stream cap, or the hub and history feeds (tests). */
  engine?: Partial<Pick<EngineDeps, "maxStreams" | "subscribe" | "loadHistory">>;
}

/**
 * The alert service of `ctx`, created on first use. The engine stays idle until
 * `startAlertEngine` runs (index.ts), so tests and tools can use the routes without
 * opening upstream streams.
 */
export function alertService(ctx: AppContext, options: AlertServiceOptions = {}): AlertService {
  let s = services.get(ctx);
  if (!s) {
    const repo = alertsRepo(ctx.db);
    const settings = options.settings ?? alertSettingsFromEnv();
    const notifier = createNotifier({
      repo,
      users: ctx.repos.users,
      settings,
      webhook: options.webhook,
      mailer: options.mailer,
      transports: options.transports,
    });
    const engine = new AlertEngine({ repo, notifier, ...alertMarket(ctx), ...options.engine });
    const knownSymbol = options.knownSymbol ?? ((symbol: string) => isKnownSymbol(getAdapter("binance", "spot"), symbol));
    const links = telegramLinks(ctx.db, repo);
    const handleUpdate = (update: unknown) =>
      handleTelegramUpdate(update, {
        links,
        send: (chatId, text) => (settings.telegramBotToken ? sendTelegram(settings.telegramBotToken, chatId, text, options.transports?.telegramFetch) : Promise.resolve()),
      });
    const enforcePlanLimit = (userId: string) => {
      const user = ctx.repos.users.findById(userId);
      if (!user) return [];
      const ids = repo.pauseOverPlanLimit(userId, limitsFor(user.plan).serverAlerts);
      for (const id of ids) engine.refresh(id);
      return ids;
    };
    s = { repo, notifier, engine, settings, transports: options.transports ?? {}, telegram: { links, handleUpdate }, knownSymbol, enforcePlanLimit };
    services.set(ctx, s);
  }
  return s;
}

/**
 * Where the alert engine reads market data: live candles through the WebSocket hub (one upstream
 * subscription shared with every browser on that stream), history through the venue adapter and
 * the SQLite candle cache, so reconnect gap-fills cost one tail request and share the venue breaker.
 */
export function alertMarket(ctx: AppContext) {
  return {
    subscribe: subscribeStream,
    loadHistory: async (symbol: string, interval: Interval, limit: number) =>
      (await cachedKlines(ctx.db, getAdapter("binance", "spot"), symbol, interval, { limit })).candles,
    streamName: klineStream,
    // Alert copy says when a feed is not live (every venue alerts run on today is live).
    feedOf: (symbol: string) => feedStamp(parseMarketRef(symbol)?.exchange ?? "binance"),
  };

}

/** Starts evaluating stored alerts against live data. Returns a stop function for shutdown. */
export function startAlertEngine(ctx: AppContext): () => void {
  const { engine } = alertService(ctx);
  engine.start();
  return () => engine.stop();
}
