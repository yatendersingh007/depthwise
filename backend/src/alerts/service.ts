import { getKlines } from "../binance/rest.js";
import { klineStream } from "../binance/stream.js";
import type { AppContext } from "../context.js";
import { subscribeStream } from "../ws/hub.js";
import { alertSettingsFromEnv, type AlertChannelSettings } from "./config.js";
import type { Mailer } from "./delivery/email.js";
import { createNotifier, type Notifier } from "./delivery/index.js";
import type { WebhookOptions } from "./delivery/webhook.js";
import { AlertEngine } from "./engine.js";
import { alertsRepo, type AlertsRepo } from "./repo.js";

/** Everything the alert routes and engine share for one AppContext. */
export interface AlertService {
  repo: AlertsRepo;
  notifier: Notifier;
  engine: AlertEngine;
  settings: AlertChannelSettings;
}

const services = new WeakMap<AppContext, AlertService>();

export interface AlertServiceOptions {
  settings?: AlertChannelSettings;
  webhook?: WebhookOptions;
  mailer?: Mailer;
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
    const notifier = createNotifier({ repo, users: ctx.repos.users, settings, webhook: options.webhook, mailer: options.mailer });
    const engine = new AlertEngine({
      repo,
      notifier,
      subscribe: subscribeStream,
      loadHistory: (symbol, interval, limit) => getKlines(symbol, interval, { limit }),
      streamName: klineStream,
    });
    s = { repo, notifier, engine, settings };
    services.set(ctx, s);
  }
  return s;
}

/** Starts evaluating stored alerts against live data. Returns a stop function for shutdown. */
export function startAlertEngine(ctx: AppContext): () => void {
  const { engine } = alertService(ctx);
  engine.start();
  return () => engine.stop();
}
